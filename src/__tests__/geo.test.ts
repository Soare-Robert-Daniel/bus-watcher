import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
		{
			type: "Feature",
			properties: { route_id: "PV1_420" },
			geometry: {
				type: "LineString",
				coordinates: [
					[24.0, 46.5],
					[24.1, 46.6],
				],
			},
		},
		{
			type: "Feature",
			properties: { route_id: "OTHER_ROUTE" },
			geometry: {
				type: "LineString",
				coordinates: [
					[25.0, 47.0],
					[25.1, 47.1],
				],
			},
		},
	],
};

let originalFetch: typeof globalThis.fetch;
let tempDir: string;

beforeEach(() => {
	originalFetch = globalThis.fetch;
	globalThis.fetch = (() =>
		Promise.resolve(
			new Response(JSON.stringify(TEST_GEOJSON), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			}),
		)) as typeof globalThis.fetch;

	tempDir = join(
		tmpdir(),
		`geo-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
	);
	mkdirSync(tempDir, { recursive: true });
});

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (tempDir) {
		rmSync(tempDir, { recursive: true, force: true });
	}
});

function makeTestConfig(overrides: Record<string, string>) {
	return ConfigProvider.fromMap(new Map(Object.entries(overrides)));
}

function cachePath() {
	return join(tempDir, "routes.geojson");
}

describe("GeoService", () => {
	it("should load tracked routes from GeoJSON", async () => {
		const provider = makeTestConfig({
			GEOJSON_URL: "https://example.com/test.geojson",
			GEOJSON_CACHE_PATH: cachePath(),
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
			GEOJSON_CACHE_PATH: cachePath(),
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
			GEOJSON_CACHE_PATH: cachePath(),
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
			GEOJSON_CACHE_PATH: cachePath(),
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
			GEOJSON_CACHE_PATH: cachePath(),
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

	describe("getGeoJson", () => {
		it("should return filtered FeatureCollection with only tracked routes", async () => {
			const provider = makeTestConfig({
				GEOJSON_URL: "https://example.com/test.geojson",
				GEOJSON_CACHE_PATH: cachePath(),
			});

			const collection = await Effect.runPromise(
				Effect.gen(function* () {
					const geo = yield* GeoService;
					return yield* geo.getGeoJson();
				}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
			);

			expect(collection.type).toBe("FeatureCollection");
			expect(collection.features).toHaveLength(2);
			const routeIds = collection.features.map((f) => f.properties?.route_id);
			expect(routeIds).toContain("PV1_418");
			expect(routeIds).toContain("PV1_420");
			expect(routeIds).not.toContain("OTHER_ROUTE");
		});

		it("should return raw coordinates (not canonical-normalized)", async () => {
			const provider = makeTestConfig({
				GEOJSON_URL: "https://example.com/test.geojson",
				GEOJSON_CACHE_PATH: cachePath(),
			});

			const collection = await Effect.runPromise(
				Effect.gen(function* () {
					const geo = yield* GeoService;
					return yield* geo.getGeoJson();
				}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
			);

			const feature418 = collection.features.find(
				(f) => f.properties?.route_id === "PV1_418",
			);
			expect(feature418).toBeDefined();
			// Raw coordinates: first point [23.5, 46.7]
			expect(feature418?.geometry.coordinates[0]).toEqual([23.5, 46.7]);
		});
	});

	describe("disk caching", () => {
		it("should write GeoJSON to cache file on initial fetch", async () => {
			const path = cachePath();
			const provider = makeTestConfig({
				GEOJSON_URL: "https://example.com/test.geojson",
				GEOJSON_CACHE_PATH: path,
			});

			await Effect.runPromise(
				Effect.gen(function* () {
					const geo = yield* GeoService;
					yield* geo.getGeoJson();
				}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
			);

			expect(existsSync(path)).toBe(true);
			const cached = JSON.parse(await Bun.file(path).text());
			expect(cached.type).toBe("FeatureCollection");
			expect(cached.features.length).toBe(3); // Full upstream collection
		});

		it("should read from cache when cache is fresh", async () => {
			const path = cachePath();
			// Pre-populate cache with different data to verify it's used
			const cachedData = {
				type: "FeatureCollection",
				features: [
					{
						type: "Feature",
						properties: { route_id: "PV1_418" },
						geometry: {
							type: "LineString",
							coordinates: [
								[10.0, 20.0],
								[10.1, 20.1],
							],
						},
					},
					{
						type: "Feature",
						properties: { route_id: "PV1_420" },
						geometry: {
							type: "LineString",
							coordinates: [
								[11.0, 21.0],
								[11.1, 21.1],
							],
						},
					},
					{
						type: "Feature",
						properties: { route_id: "PV1_438" },
						geometry: {
							type: "LineString",
							coordinates: [
								[12.0, 22.0],
								[12.1, 22.1],
							],
						},
					},
				],
			};
			writeFileSync(path, JSON.stringify(cachedData), "utf-8");

			const provider = makeTestConfig({
				GEOJSON_URL: "https://example.com/test.geojson",
				GEOJSON_CACHE_PATH: path,
			});

			const collection = await Effect.runPromise(
				Effect.gen(function* () {
					const geo = yield* GeoService;
					return yield* geo.getGeoJson();
				}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
			);

			// Should use cached data (coordinates 10.0 not 23.5)
			const feature418 = collection.features.find(
				(f) => f.properties?.route_id === "PV1_418",
			);
			expect(feature418?.geometry.coordinates[0]).toEqual([10.0, 20.0]);
		});

		it("should re-fetch when cache is stale", async () => {
			const path = cachePath();
			// Pre-populate cache with stale data (TTL of 0 forces refresh)
			const staleData = {
				type: "FeatureCollection",
				features: [
					{
						type: "Feature",
						properties: { route_id: "PV1_418" },
						geometry: {
							type: "LineString",
							coordinates: [
								[99.0, 99.0],
								[99.1, 99.1],
							],
						},
					},
					{
						type: "Feature",
						properties: { route_id: "PV1_420" },
						geometry: {
							type: "LineString",
							coordinates: [
								[88.0, 88.0],
								[88.1, 88.1],
							],
						},
					},
					{
						type: "Feature",
						properties: { route_id: "PV1_438" },
						geometry: {
							type: "LineString",
							coordinates: [
								[77.0, 77.0],
								[77.1, 77.1],
							],
						},
					},
				],
			};
			writeFileSync(path, JSON.stringify(staleData), "utf-8");

			const provider = makeTestConfig({
				GEOJSON_URL: "https://example.com/test.geojson",
				GEOJSON_CACHE_PATH: path,
				GEOJSON_CACHE_TTL_MS: "0", // Always stale
			});

			const collection = await Effect.runPromise(
				Effect.gen(function* () {
					const geo = yield* GeoService;
					return yield* geo.getGeoJson();
				}).pipe(Effect.provide(GeoLive), Effect.withConfigProvider(provider)),
			);

			// Should use fresh data from fetch (not stale cache)
			const feature418 = collection.features.find(
				(f) => f.properties?.route_id === "PV1_418",
			);
			expect(feature418?.geometry.coordinates[0]).toEqual([23.5, 46.7]);
		});
	});
});
