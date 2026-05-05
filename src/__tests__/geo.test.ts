import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { ConfigProvider, Effect } from "effect";
import { GeoLive, GeoService } from "../services/GeoService.ts";

const TEST_GEOJSON = {
	type: "FeatureCollection",
	features: [
		{
			type: "Feature",
			properties: { route_id: "PV1_418" },
			geometry: {
				type: "LineString",
				coordinates: [
					[23.5, 46.7], // south-most (lng, lat)
					[23.6, 46.8],
					[23.7, 46.9], // north-most
				],
			},
		},
	],
};

let originalFetch: typeof globalThis.fetch;

beforeEach(() => {
	originalFetch = globalThis.fetch;
	globalThis.fetch = (() =>
		Promise.resolve(
			new Response(JSON.stringify(TEST_GEOJSON), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		)) as typeof globalThis.fetch;
});

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function makeTestConfig(overrides: Record<string, string>) {
	return ConfigProvider.fromMap(new Map(Object.entries(overrides)));
}

describe("GeoService", () => {
	it("should load tracked routes from GeoJSON", async () => {
		const provider = makeTestConfig({
			GEOJSON_URL: "https://example.com/test.geojson",
		});

		const route = await Effect.runPromise(
			Effect.gen(function* () {
				const geo = yield* GeoService;
				return geo.getRoute("PV1_418");
			}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
		);

		expect(route).toBeDefined();
		expect(route?.routeId).toBe("PV1_418");
		expect(route?.totalLengthKm).toBeGreaterThan(0);
	});

	it("should return undefined for unknown route", async () => {
		const provider = makeTestConfig({
			GEOJSON_URL: "https://example.com/test.geojson",
		});

		const route = await Effect.runPromise(
			Effect.gen(function* () {
				const geo = yield* GeoService;
				return geo.getRoute("UNKNOWN_ROUTE");
			}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
		);

		expect(route).toBeUndefined();
	});

	it("should snap a point to the route and return projectedKm + tangent", async () => {
		const provider = makeTestConfig({
			GEOJSON_URL: "https://example.com/test.geojson",
		});

		const snap = await Effect.runPromise(
			Effect.gen(function* () {
				const geo = yield* GeoService;
				return geo.snap("PV1_418", 46.8, 23.6);
			}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
		);

		expect(snap).not.toBeNull();
		expect(typeof snap?.projectedKm).toBe("number");
		expect(snap?.projectedKm).toBeGreaterThanOrEqual(0);
		expect(Array.isArray(snap?.tangent)).toBe(true);
		expect(snap?.tangent).toHaveLength(2);
	});

	it("should return null for unknown routeId on snap", async () => {
		const provider = makeTestConfig({
			GEOJSON_URL: "https://example.com/test.geojson",
		});

		const snap = await Effect.runPromise(
			Effect.gen(function* () {
				const geo = yield* GeoService;
				return geo.snap("UNKNOWN", 46.8, 23.6);
			}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
		);

		expect(snap).toBeNull();
	});

	it("should normalize route direction to canonical (south-to-north)", async () => {
		const provider = makeTestConfig({
			GEOJSON_URL: "https://example.com/test.geojson",
		});

		const route = await Effect.runPromise(
			Effect.gen(function* () {
				const geo = yield* GeoService;
				return geo.getRoute("PV1_418");
			}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
		);

		// The test GeoJSON goes south→north (lat 46.7 → 46.9), so canonical should be as-is
		expect(route).toBeDefined();
		const coords = route?.canonicalCoords;
		expect(coords?.[0]?.[1]).toBeLessThan(
			coords?.[coords.length - 1]?.[1] ?? 0,
		);
	});
});
