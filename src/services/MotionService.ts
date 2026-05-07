import * as turf from "@turf/turf";
import { gte } from "drizzle-orm";
import { Config, Context, Effect, Layer, SynchronizedRef } from "effect";
import { DatabaseService } from "../db/client.ts";
import { busPings } from "../db/schema.ts";
import { toOffsetISO } from "../lib/time.ts";
import type {
	BusDirection,
	BusMotionState,
	BusPosition,
	EnrichedBusPosition,
	SpeedHistoryEntry,
} from "../lib/types.ts";
import { BusDirection as BusDirectionVal } from "../lib/types.ts";
import { GeoService } from "./GeoService.ts";

const SPEED_HISTORY_WINDOW_MS = 300_000; // 5 min
const MIN_SPEED_DATA_MS = 60_000; // 1 min
const MIN_MOVEMENT_KM = 0.02;
const MIN_DIRECTION_SCORE = 0.15;

export class MotionService extends Context.Tag("MotionService")<
	MotionService,
	{
		readonly updateAll: (buses: BusPosition[]) => Effect.Effect<void, Error>;
		readonly getByRoute: (
			routeId: string,
		) => Effect.Effect<EnrichedBusPosition[], Error>;
		readonly getAll: () => Effect.Effect<EnrichedBusPosition[], Error>;
		readonly recoverFromDb: Effect.Effect<void, Error>;
		readonly fetchedAt: () => string;
	}
>() {}

function pruneSpeedHistory(
	history: SpeedHistoryEntry[],
	now: number,
): SpeedHistoryEntry[] {
	const cutoff = now - SPEED_HISTORY_WINDOW_MS;
	return history.filter((e) => e.timestamp >= cutoff);
}

function computeAvgSpeedKmH(history: SpeedHistoryEntry[]): {
	avgSpeedKmH: number | null;
	speedProgress: number;
} {
	if (history.length < 2) return { avgSpeedKmH: null, speedProgress: 0 };
	const oldest = history[0];
	const newest = history[history.length - 1];
	const dtMs = newest.timestamp - oldest.timestamp;
	const speedProgress = Math.min(1, dtMs / MIN_SPEED_DATA_MS);
	if (dtMs < MIN_SPEED_DATA_MS) {
		return { avgSpeedKmH: null, speedProgress };
	}
	const dKm = newest.projectedKm - oldest.projectedKm;
	const dHours = dtMs / 3_600_000;
	if (dHours <= 0) return { avgSpeedKmH: null, speedProgress };
	return { avgSpeedKmH: Math.abs(dKm / dHours), speedProgress };
}

function calculateEta(
	distanceKm: number | null,
	speedKmH: number | null,
): number | null {
	if (distanceKm === null || speedKmH === null || speedKmH <= 0) return null;
	return (distanceKm / speedKmH) * 60;
}

export const MotionLive = Layer.effect(
	MotionService,
	Effect.gen(function* () {
		const geo = yield* GeoService;
		const { db } = yield* DatabaseService;
		const tz = yield* Config.string("TZ").pipe(
			Config.withDefault("Europe/Bucharest"),
		);
		const stationaryThresholdMs = yield* Config.number(
			"STATIONARY_THRESHOLD_MS",
		).pipe(Config.withDefault(600_000));

		const stateRef = yield* SynchronizedRef.make(
			new Map<string, BusMotionState>(),
		);
		const fetchedAtRef = yield* SynchronizedRef.make<string>(
			toOffsetISO(new Date(), tz),
		);

		const recoverFromDb = Effect.gen(function* () {
			const cutoffMs = Date.now() - SPEED_HISTORY_WINDOW_MS;
			const cutoffDate = new Date(cutoffMs);

			const rows = yield* Effect.tryPromise({
				try: () =>
					db
						.select()
						.from(busPings)
						.where(gte(busPings.createdAt, cutoffDate))
						.orderBy(busPings.createdAt),
				catch: (e) => new Error(`Recover query failed: ${e}`),
			});

			const grouped = new Map<string, typeof rows>();
			for (const row of rows) {
				const arr = grouped.get(row.entityId) ?? [];
				arr.push(row);
				grouped.set(row.entityId, arr);
			}

			const newMap = new Map<string, BusMotionState>();
			for (const [entityId, pings] of grouped) {
				if (pings.length === 0) continue;
				const last = pings[pings.length - 1];

				const history: SpeedHistoryEntry[] = [];
				for (const p of pings) {
					const snapped = geo.snap(p.routeId, p.latitude, p.longitude);
					if (snapped) {
						history.push({
							projectedKm: snapped.projectedKm,
							timestamp: p.createdAt.getTime(),
						});
					}
				}

				// Reconstruct lastMovedAt: find the last entry where projectedKm changed
				let lastMovedAt = pings[0]?.createdAt.getTime() ?? Date.now();
				for (let i = 1; i < history.length; i++) {
					if (history[i]?.projectedKm !== history[i - 1]?.projectedKm) {
						lastMovedAt = history[i]?.timestamp ?? lastMovedAt;
					}
				}

				const lastSnap = geo.snap(last.routeId, last.latitude, last.longitude);
				newMap.set(entityId, {
					entityId,
					routeId: last.routeId,
					lat: last.latitude,
					lng: last.longitude,
					lastUpdated: last.createdAt.getTime(),
					lastMovedAt,
					projectedKm: lastSnap?.projectedKm,
					speedHistory: history,
				});
			}

			yield* SynchronizedRef.set(stateRef, newMap);
			yield* Effect.log(`Recovered motion state for ${newMap.size} buses`);
		});

		const updateAll = (buses: BusPosition[]) =>
			Effect.gen(function* () {
				const now = Date.now();
				const nowDate = new Date(now);

				// Persist slim pings (Drizzle custom type auto-converts Date → ISO 8601 text)
				if (buses.length > 0) {
					yield* Effect.tryPromise({
						try: () =>
							db.insert(busPings).values(
								buses.map((b) => ({
									entityId: b.id,
									latitude: b.latitude,
									longitude: b.longitude,
									routeId: b.routeId,
									createdAt: nowDate,
								})),
							),
						catch: (e) => new Error(`Insert failed: ${e}`),
					}).pipe(
						Effect.tapError((e) =>
							Effect.logWarning(`DB insert error: ${e.message}`),
						),
						Effect.catchAll(() => Effect.void),
					);
				}

				// Update motion state
				yield* SynchronizedRef.update(stateRef, (current) => {
					const next = new Map(current);
					for (const bus of buses) {
						const prev = next.get(bus.id);
						const snapped = geo.snap(bus.routeId, bus.latitude, bus.longitude);

						const speedHistory: SpeedHistoryEntry[] = prev
							? pruneSpeedHistory(prev.speedHistory, now)
							: [];
						if (snapped) {
							speedHistory.push({
								projectedKm: snapped.projectedKm,
								timestamp: now,
							});
						}

						// Check if bus has moved significantly
						let hasMoved = false;
						if (prev) {
							const movedKm = turf.distance(
								turf.point([prev.lng, prev.lat]),
								turf.point([bus.longitude, bus.latitude]),
								{ units: "kilometers" },
							);
							hasMoved = movedKm >= MIN_MOVEMENT_KM;
						}
						const lastMovedAt = hasMoved ? now : (prev?.lastMovedAt ?? now);

						// Direction detection
						let computedDirectionId = prev?.computedDirectionId;
						let directionComputed = prev?.directionComputed ?? false;

						if (prev && snapped && typeof bus.directionId !== "number") {
							const moveDx = bus.longitude - prev.lng;
							const moveDy = bus.latitude - prev.lat;
							const moveMag = Math.sqrt(moveDx * moveDx + moveDy * moveDy);
							if (hasMoved && moveMag > 0) {
								const nx = moveDx / moveMag;
								const ny = moveDy / moveMag;
								const dot = nx * snapped.tangent[0] + ny * snapped.tangent[1];
								if (dot > MIN_DIRECTION_SCORE) {
									computedDirectionId = 0;
									directionComputed = true;
								} else if (dot < -MIN_DIRECTION_SCORE) {
									computedDirectionId = 1;
									directionComputed = true;
								}
							}
						} else if (typeof bus.directionId === "number") {
							computedDirectionId = bus.directionId;
							directionComputed = false;
						}

						next.set(bus.id, {
							entityId: bus.id,
							routeId: bus.routeId,
							lat: bus.latitude,
							lng: bus.longitude,
							lastUpdated: now,
							lastMovedAt,
							projectedKm: snapped?.projectedKm,
							computedDirectionId,
							directionComputed,
							speedHistory,
							label: bus.label || prev?.label,
							licensePlate: bus.licensePlate || prev?.licensePlate,
							startTime: bus.startTime ?? prev?.startTime,
						});
					}
					return next;
				});

				yield* SynchronizedRef.set(fetchedAtRef, toOffsetISO(nowDate, tz));
			});

		const enrichState = (state: BusMotionState): EnrichedBusPosition => {
			const route = geo.getRoute(state.routeId);
			const isStationary =
				state.lastUpdated - state.lastMovedAt >= stationaryThresholdMs;

			let direction: BusDirection;
			if (isStationary) {
				direction = BusDirectionVal.Stationary;
			} else if (typeof state.computedDirectionId === "number") {
				direction =
					state.computedDirectionId === 0
						? BusDirectionVal.Outbound
						: BusDirectionVal.Inbound;
			} else {
				direction = BusDirectionVal.Unknown;
			}

			let remainingDistanceKm: number | null = null;
			if (
				route &&
				typeof state.projectedKm === "number" &&
				typeof state.computedDirectionId === "number" &&
				!isStationary
			) {
				remainingDistanceKm =
					state.computedDirectionId === 0
						? route.totalLengthKm - state.projectedKm
						: state.projectedKm;
			}

			const { avgSpeedKmH: rawSpeedKmH, speedProgress } = computeAvgSpeedKmH(
				state.speedHistory,
			);
			const avgSpeedKmH = isStationary ? 0 : rawSpeedKmH;
			const etaMinutes = isStationary
				? null
				: calculateEta(remainingDistanceKm, rawSpeedKmH);

			return {
				id: state.entityId,
				label: state.label,
				licensePlate: state.licensePlate,
				latitude: state.lat,
				longitude: state.lng,
				timestamp: toOffsetISO(new Date(state.lastUpdated), tz),
				routeId: state.routeId,
				direction,
				directionComputed: state.directionComputed ?? false,
				startTime: state.startTime,
				projectedKm: state.projectedKm ?? null,
				remainingDistanceKm,
				avgSpeedKmH,
				speedProgress,
				etaMinutes,
			};
		};

		const getByRoute = (routeId: string) =>
			Effect.gen(function* () {
				const map = yield* SynchronizedRef.get(stateRef);
				const result: EnrichedBusPosition[] = [];

				for (const state of map.values()) {
					if (state.routeId !== routeId) continue;
					result.push(enrichState(state));
				}

				return result;
			});

		const getAll = () =>
			Effect.gen(function* () {
				const map = yield* SynchronizedRef.get(stateRef);
				return Array.from(map.values()).map(enrichState);
			});

		const fetchedAt = () => {
			// Synchronous snapshot; SynchronizedRef.get is effectful so we keep a
			// mirror via Ref at update time. Simpler: read at call site.
			return Effect.runSync(SynchronizedRef.get(fetchedAtRef));
		};

		return { updateAll, getByRoute, getAll, recoverFromDb, fetchedAt };
	}),
);
