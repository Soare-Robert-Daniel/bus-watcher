import * as turf from "@turf/turf";
import { Config, Context, Effect, Layer } from "effect";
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
	}
>() {}

function normalizeRouteDirection(rawCoords: number[][]): {
	canonicalCoords: number[][];
	totalLengthKm: number;
} {
	if (rawCoords.length < 2) {
		return { canonicalCoords: rawCoords, totalLengthKm: 0 };
	}
	const first = rawCoords[0]!;
	const last = rawCoords[rawCoords.length - 1]!;
	// Reverse if first point's longitude > last point's longitude (south-to-north canonical)
	const shouldReverse = (first[1] ?? 0) > (last[1] ?? 0);
	const canonical = shouldReverse ? [...rawCoords].reverse() : rawCoords;
	const line = turf.lineString(canonical);
	const totalLengthKm = turf.length(line, { units: "kilometers" });
	return { canonicalCoords: canonical, totalLengthKm };
}

function tangentAt(coords: number[][], index: number): [number, number] {
	const i = Math.max(0, Math.min(coords.length - 2, index));
	const a = coords[i]!;
	const b = coords[i + 1]!;
	const dx = (b[0] ?? 0) - (a[0] ?? 0);
	const dy = (b[1] ?? 0) - (a[1] ?? 0);
	const mag = Math.sqrt(dx * dx + dy * dy);
	if (mag === 0) return [0, 0];
	return [dx / mag, dy / mag];
}

export const GeoLive = Layer.effect(
	GeoService,
	Effect.gen(function* () {
		const url = yield* Config.string("GEOJSON_URL").pipe(
			Config.withDefault(
				"https://maps.mo-bi.ro/data/layers/routes_iun2024.geojson",
			),
		);

		yield* Effect.log(`Loading route geometry from ${url}`);

		const response = yield* Effect.tryPromise({
			try: () => fetch(url),
			catch: (e) => new Error(`GeoJSON fetch failed: ${e}`),
		});

		if (!response.ok) {
			return yield* Effect.fail(
				new Error(`GeoJSON returned ${response.status}`),
			);
		}

		const collection = (yield* Effect.tryPromise({
			try: () => response.json() as Promise<GeoJsonCollection>,
			catch: (e) => new Error(`GeoJSON parse failed: ${e}`),
		})) as GeoJsonCollection;

		const routes = new Map<string, RouteGeometry>();
		for (const target of TRACKED_ROUTE_IDS) {
			const feature = collection.features.find(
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

		return { getRoute, snap };
	}),
);
