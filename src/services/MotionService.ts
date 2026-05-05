import * as turf from "@turf/turf";
import { gte, sql } from "drizzle-orm";
import { Config, Context, Effect, Layer, SynchronizedRef } from "effect";
import { DatabaseService } from "../db/client.ts";
import { busPings } from "../db/schema.ts";
import { toOffsetISO } from "../lib/time.ts";
import type {
	BusMotionState,
	BusPosition,
	EnrichedBusPosition,
	SpeedHistoryEntry,
} from "../lib/types.ts";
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
	const oldest = history[0]!;
	const newest = history[history.length - 1]!;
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
				const last = pings[pings.length - 1]!;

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

				const lastSnap = geo.snap(last.routeId, last.latitude, last.longitude);
				newMap.set(entityId, {
					entityId,
					routeId: last.routeId,
					lat: last.latitude,
					lng: last.longitude,
					lastUpdated: last.createdAt.getTime(),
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

						// Direction detection
						let computedDirectionId = prev?.computedDirectionId;
						let directionComputed = prev?.directionComputed ?? false;

						if (prev && snapped && typeof bus.directionId !== "number") {
							const moveDx = bus.longitude - prev.lng;
							const moveDy = bus.latitude - prev.lat;
							const moveMag = Math.sqrt(moveDx * moveDx + moveDy * moveDy);
							const movedKm = turf.distance(
								turf.point([prev.lng, prev.lat]),
								turf.point([bus.longitude, bus.latitude]),
								{ units: "kilometers" },
							);
							if (movedKm >= MIN_MOVEMENT_KM && moveMag > 0) {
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

		const getByRoute = (routeId: string) =>
			Effect.gen(function* () {
				const map = yield* SynchronizedRef.get(stateRef);
				const route = geo.getRoute(routeId);
				const result: EnrichedBusPosition[] = [];

				for (const state of map.values()) {
					if (state.routeId !== routeId) continue;

					const direction =
						typeof state.computedDirectionId === "number"
							? state.computedDirectionId
							: null;

					let remainingDistanceKm: number | null = null;
					if (
						route &&
						typeof state.projectedKm === "number" &&
						direction !== null
					) {
						remainingDistanceKm =
							direction === 0
								? route.totalLengthKm - state.projectedKm
								: state.projectedKm;
					}

					const { avgSpeedKmH, speedProgress } = computeAvgSpeedKmH(
						state.speedHistory,
					);
					const etaMinutes = calculateEta(remainingDistanceKm, avgSpeedKmH);

					result.push({
						id: state.entityId,
						label: state.label,
						licensePlate: state.licensePlate,
						latitude: state.lat,
						longitude: state.lng,
						timestamp: toOffsetISO(new Date(state.lastUpdated), tz),
						routeId: state.routeId,
						directionId: direction,
						directionComputed: state.directionComputed ?? false,
						startTime: state.startTime,
						projectedKm: state.projectedKm ?? null,
						remainingDistanceKm,
						avgSpeedKmH,
						speedProgress,
						etaMinutes,
					});
				}

				return result;
			});

		const fetchedAt = () => {
			// Synchronous snapshot; SynchronizedRef.get is effectful so we keep a
			// mirror via Ref at update time. Simpler: read at call site.
			return Effect.runSync(SynchronizedRef.get(fetchedAtRef));
		};

		// Prune old DB pings periodically (older than 1 day)
		const pruneOld = Effect.tryPromise({
			try: () =>
				db.run(
					sql`DELETE FROM bus_pings WHERE created_at < ${new Date(Date.now() - 86_400_000)}`,
				),
			catch: (e) => new Error(`Prune failed: ${e}`),
		}).pipe(Effect.catchAll(() => Effect.void));

		return { updateAll, getByRoute, recoverFromDb, fetchedAt };
	}),
);
