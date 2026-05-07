import { describe, expect, it } from "bun:test";
import { ConfigProvider, Effect, Layer } from "effect";
import { createHandler } from "../api/routes.ts";
import type { EnrichedBusPosition } from "../lib/types.ts";
import { BusDirection } from "../lib/types.ts";
import { GeoService } from "../services/GeoService.ts";
import { MotionService } from "../services/MotionService.ts";
import {
	RateLimitLive,
	type RateLimitService,
} from "../services/RateLimitService.ts";

const MOCK_GEOJSON = {
	type: "FeatureCollection",
	features: [
		{
			type: "Feature",
			properties: { route_id: "PV1_418" },
			geometry: {
				type: "LineString",
				coordinates: [
					[23.5, 46.7],
					[23.7, 46.9],
				],
			},
		},
	],
};

const MockGeoService = Layer.succeed(
	GeoService,
	GeoService.of({
		getRoute: () => undefined,
		snap: () => ({
			projectedKm: 1.5,
			index: 0,
			tangent: [1, 0] as [number, number],
		}),
		getGeoJson: () => Effect.succeed(MOCK_GEOJSON),
	}),
);

const ALL_BUSES: EnrichedBusPosition[] = [
	{
		id: "V123",
		latitude: 46.77,
		longitude: 23.59,
		timestamp: "2024-05-06T14:30:00.000+03:00",
		routeId: "PV1_418",
		direction: BusDirection.Outbound,
		directionComputed: false,
		projectedKm: 5.0,
		remainingDistanceKm: 15.0,
		avgSpeedKmH: 30.0,
		speedProgress: 1,
		etaMinutes: 30,
	},
	{
		id: "V456",
		latitude: 46.8,
		longitude: 23.62,
		timestamp: "2024-05-06T14:30:00.000+03:00",
		routeId: "PV1_420",
		direction: BusDirection.Inbound,
		directionComputed: true,
		projectedKm: 8.0,
		remainingDistanceKm: 12.0,
		avgSpeedKmH: 25.0,
		speedProgress: 0.8,
		etaMinutes: 29,
	},
];

const MockMotionService = Layer.succeed(
	MotionService,
	MotionService.of({
		updateAll: () => Effect.void,
		getByRoute: (routeId: string) =>
			Effect.succeed(ALL_BUSES.filter((b) => b.routeId === routeId)),
		getAll: () => Effect.succeed(ALL_BUSES),
		recoverFromDb: Effect.void,
		fetchedAt: () => "2024-05-06T14:30:00.000+03:00",
	}),
);

const configProvider = ConfigProvider.fromMap(
	new Map([
		["RATE_LIMIT_MAX", "100"],
		["RATE_LIMIT_WINDOW_MS", "60000"],
	]),
);

const fullLayer = Layer.merge(
	Layer.merge(MockMotionService, MockGeoService),
	RateLimitLive,
);

const testRuntime = await Effect.runPromise(
	Effect.gen(function* () {
		return yield* Effect.runtime<
			MotionService | RateLimitService | GeoService
		>();
	}).pipe(Effect.provide(fullLayer), Effect.withConfigProvider(configProvider)),
);

const handler = createHandler(testRuntime);

describe("createHandler", () => {
	it("should return 200 for /api/v1/health", async () => {
		const req = new Request("http://localhost/api/v1/health");
		const res = await handler(req);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.status).toBe("ok");
	});

	it("should return OpenAPI spec for /api/v1/schema", async () => {
		const req = new Request("http://localhost/api/v1/schema");
		const res = await handler(req);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.openapi).toBe("3.0.3");
	});

	it("should return 400 for unknown route number", async () => {
		const req = new Request("http://localhost/api/v1/bus/999");
		const res = await handler(req);
		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body.error).toContain("Unknown route");
	});

	it("should return 404 for unmatched paths", async () => {
		const req = new Request("http://localhost/api/v1/missing");
		const res = await handler(req);
		expect(res.status).toBe(404);
		const body = await res.json();
		expect(body.error).toBe("Not found");
	});

	it("should return bus data for valid route", async () => {
		const req = new Request("http://localhost/api/v1/bus/418");
		const res = await handler(req);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.buses).toHaveLength(1);
		expect(body.buses[0].id).toBe("V123");
		expect(body.fetchedAt).toBeDefined();
	});

	it("should return all bus data for /api/v1/buses", async () => {
		const req = new Request("http://localhost/api/v1/buses");
		const res = await handler(req);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.buses).toHaveLength(2);
		expect(body.buses.map((b: EnrichedBusPosition) => b.id)).toContain("V123");
		expect(body.buses.map((b: EnrichedBusPosition) => b.id)).toContain("V456");
		expect(body.fetchedAt).toBeDefined();
	});

	it("should set no-cache header on /api/v1/buses response", async () => {
		const req = new Request("http://localhost/api/v1/buses");
		const res = await handler(req);
		expect(res.headers.get("Cache-Control")).toBe("no-cache");
	});

	it("should return GeoJSON for /api/v1/routes/geojson", async () => {
		const req = new Request("http://localhost/api/v1/routes/geojson");
		const res = await handler(req);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe("FeatureCollection");
		expect(body.features).toHaveLength(1);
		expect(body.features[0].properties.route_id).toBe("PV1_418");
	});

	it("should set Cache-Control header on GeoJSON response", async () => {
		const req = new Request("http://localhost/api/v1/routes/geojson");
		const res = await handler(req);
		expect(res.headers.get("Cache-Control")).toBe("public, max-age=86400");
	});
});
