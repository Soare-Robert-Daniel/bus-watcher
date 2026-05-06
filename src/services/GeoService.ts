import {
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import * as turf from "@turf/turf";
import {
	Config,
	Context,
	Effect,
	Layer,
	Schedule,
	Stream,
	SynchronizedRef,
} from "effect";
import type { RouteGeometry } from "../lib/types.ts";

const TRACKED_ROUTE_IDS = ["PV1_418", "PV1_420", "PV1_438"] as const;

interface GeoJsonFeature {
	type: "Feature";
	properties: { route_id?: string };
	geometry: {
		type: "LineString";
		coordinates: number[][];
	};
}

interface GeoJsonCollection {
	type: "FeatureCollection";
	features: GeoJsonFeature[];
}

export interface SnapResult {
	/** Distance along the canonical line in km */
	projectedKm: number;
	/** Vertex index */
	index: number;
	/** Tangent unit vector [dLng, dLat] at the snapped point */
	tangent: [number, number];
}

export class GeoService extends Context.Tag("GeoService")<
	GeoService,
	{
		readonly getRoute: (routeId: string) => RouteGeometry | undefined;
		readonly snap: (
			routeId: string,
			lat: number,
			lng: number,
		) => SnapResult | null;
		readonly getGeoJson: () => Effect.Effect<GeoJsonCollection, Error>;
	}
>() {}

function normalizeRouteDirection(rawCoords: number[][]): {
	canonicalCoords: number[][];
	totalLengthKm: number;
} {
	if (rawCoords.length < 2) {
		return { canonicalCoords: rawCoords, totalLengthKm: 0 };
	}
	const first = rawCoords[0];
	const last = rawCoords[rawCoords.length - 1];
	// Reverse if first point's longitude > last point's longitude (south-to-north canonical)
	const shouldReverse = (first[1] ?? 0) > (last[1] ?? 0);
	const canonical = shouldReverse ? [...rawCoords].reverse() : rawCoords;
	const line = turf.lineString(canonical);
	const totalLengthKm = turf.length(line, { units: "kilometers" });
	return { canonicalCoords: canonical, totalLengthKm };
}

function tangentAt(coords: number[][], index: number): [number, number] {
	const i = Math.max(0, Math.min(coords.length - 2, index));
	const a = coords[i];
	const b = coords[i + 1];
	const dx = (b[0] ?? 0) - (a[0] ?? 0);
	const dy = (b[1] ?? 0) - (a[1] ?? 0);
	const mag = Math.sqrt(dx * dx + dy * dy);
	if (mag === 0) return [0, 0];
	return [dx / mag, dy / mag];
}

function isCacheFresh(cachePath: string, ttlMs: number): boolean {
	if (!existsSync(cachePath)) return false;
	try {
		const { mtimeMs } = statSync(cachePath);
		return Date.now() - mtimeMs < ttlMs;
	} catch {
		return false;
	}
}

function readCache(cachePath: string): GeoJsonCollection | null {
	try {
		const raw = readFileSync(cachePath, "utf-8");
		return JSON.parse(raw) as GeoJsonCollection;
	} catch {
		return null;
	}
}

function writeCache(cachePath: string, data: GeoJsonCollection): void {
	try {
		const dir = dirname(cachePath);
		if (!existsSync(dir)) {
			mkdirSync(dir, { recursive: true });
		}
		writeFileSync(cachePath, JSON.stringify(data), "utf-8");
	} catch (e) {
		// Cache write failure is non-fatal
		Effect.runSync(Effect.logWarning(`Failed to write GeoJSON cache: ${e}`));
	}
}

function fetchGeoJson(url: string): Effect.Effect<GeoJsonCollection, Error> {
	return Effect.gen(function* () {
		yield* Effect.log(`Fetching GeoJSON from ${url}`);
		const response = yield* Effect.tryPromise({
			try: () => fetch(url),
			catch: (e) => new Error(`GeoJSON fetch failed: ${e}`),
		});
		if (!response.ok) {
			return yield* Effect.fail(
				new Error(`GeoJSON returned ${response.status}`),
			);
		}
		return yield* Effect.tryPromise({
			try: () => response.json() as Promise<GeoJsonCollection>,
			catch: (e) => new Error(`GeoJSON parse failed: ${e}`),
		});
	});
}

function filterTrackedFeatures(
	collection: GeoJsonCollection,
): GeoJsonCollection {
	return {
		type: "FeatureCollection",
		features: collection.features.filter((f) =>
			TRACKED_ROUTE_IDS.includes(
				f.properties?.route_id as (typeof TRACKED_ROUTE_IDS)[number],
			),
		),
	};
}

export const GeoLive = Layer.effect(
	GeoService,
	Effect.gen(function* () {
		const url = yield* Config.string("GEOJSON_URL").pipe(
			Config.withDefault(
				"https://maps.mo-bi.ro/data/layers/routes_iun2024.geojson",
			),
		);
		const cachePath = yield* Config.string("GEOJSON_CACHE_PATH").pipe(
			Config.withDefault("./storage/routes.geojson"),
		);
		const cacheTtlMs = yield* Config.integer("GEOJSON_CACHE_TTL_MS").pipe(
			Config.withDefault(86_400_000),
		);
		const refreshIntervalMs = yield* Config.integer(
			"GEOJSON_REFRESH_INTERVAL_MS",
		).pipe(Config.withDefault(86_400_000));

		// Load initial GeoJSON: disk cache if fresh, otherwise fetch
		const loadInitial = Effect.gen(function* () {
			if (isCacheFresh(cachePath, cacheTtlMs)) {
				const cached = readCache(cachePath);
				if (cached) {
					yield* Effect.log(`Loaded GeoJSON from cache: ${cachePath}`);
					return cached;
				}
			}
			const collection = yield* fetchGeoJson(url);
			writeCache(cachePath, collection);
			return collection;
		});

		const initialCollection = yield* loadInitial;

		// SynchronizedRef holds the filtered raw GeoJSON for the endpoint
		const geoJsonRef = yield* SynchronizedRef.make<GeoJsonCollection>(
			filterTrackedFeatures(initialCollection),
		);

		// Extract canonical routes for snap-to-route
		const routes = new Map<string, RouteGeometry>();
		for (const target of TRACKED_ROUTE_IDS) {
			const feature = initialCollection.features.find(
				(f) => f.properties?.route_id === target,
			);
			if (!feature) {
				yield* Effect.logWarning(`Route ${target} not found in GeoJSON`);
				continue;
			}
			const { canonicalCoords, totalLengthKm } = normalizeRouteDirection(
				feature.geometry.coordinates,
			);
			routes.set(target, { routeId: target, canonicalCoords, totalLengthKm });
		}

		yield* Effect.log(`Loaded ${routes.size} routes`);

		// Background scheduled refresh: re-fetch daily, update cache + in-memory ref + canonical routes
		const refreshStream = Stream.fromSchedule(
			Schedule.spaced(`${refreshIntervalMs} millis`),
		).pipe(
			Stream.tap(() =>
				Effect.gen(function* () {
					const collection = yield* fetchGeoJson(url).pipe(
						Effect.tap((c) => writeCache(cachePath, c)),
						Effect.tapError((e) =>
							Effect.logWarning(`GeoJSON refresh failed: ${e.message}`),
						),
						Effect.catchAll(() =>
							Effect.gen(function* () {
								const cached = readCache(cachePath);
								if (cached) {
									yield* Effect.log("Using stale cache after refresh failure");
									return cached;
								}
								return yield* Effect.fail(
									new Error("No cache available after refresh failure"),
								);
							}),
						),
					);
					yield* SynchronizedRef.set(
						geoJsonRef,
						filterTrackedFeatures(collection),
					);
					// Update canonical routes
					for (const target of TRACKED_ROUTE_IDS) {
						const feature = collection.features.find(
							(f) => f.properties?.route_id === target,
						);
						if (!feature) continue;
						const { canonicalCoords, totalLengthKm } = normalizeRouteDirection(
							feature.geometry.coordinates,
						);
						routes.set(target, {
							routeId: target,
							canonicalCoords,
							totalLengthKm,
						});
					}
					yield* Effect.log("GeoJSON refreshed and cache updated");
				}),
			),
			Stream.runDrain,
			Effect.fork,
		);
		yield* refreshStream;

		const getRoute = (routeId: string) => routes.get(routeId);

		const snap = (
			routeId: string,
			lat: number,
			lng: number,
		): SnapResult | null => {
			const r = routes.get(routeId);
			if (!r || r.canonicalCoords.length < 2) return null;
			const line = turf.lineString(r.canonicalCoords);
			const point = turf.point([lng, lat]);
			const snapped = turf.nearestPointOnLine(line, point, {
				units: "kilometers",
			});
			const projectedKm = (snapped.properties.location as number) ?? 0;
			const index = (snapped.properties.index as number) ?? 0;
			const tangent = tangentAt(r.canonicalCoords, index);
			return { projectedKm, index, tangent };
		};

		const getGeoJson = () =>
			Effect.gen(function* () {
				return yield* SynchronizedRef.get(geoJsonRef);
			});

		return { getRoute, snap, getGeoJson };
	}),
);
