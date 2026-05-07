import { describe, expect, it } from "bun:test";
import type { Client } from "@libsql/client";
import { ConfigProvider, Effect, Layer } from "effect";
import type { Database } from "../db/client.ts";
import { DatabaseService } from "../db/client.ts";
import type { BusPosition } from "../lib/types.ts";
import { BusDirection } from "../lib/types.ts";
import { GeoService, type SnapResult } from "../services/GeoService.ts";
import { MotionLive, MotionService } from "../services/MotionService.ts";

function makeTestConfig(overrides: Record<string, string>) {
	return ConfigProvider.fromMap(
		new Map([["TZ", "UTC"], ...Object.entries(overrides)]),
	);
}

const MOCK_SNAP_RESULT: SnapResult = {
	projectedKm: 5.0,
	index: 1,
	tangent: [0.6, 0.8] as [number, number],
};

const MockGeoService = Layer.succeed(
	GeoService,
	GeoService.of({
		getRoute: () => ({
			routeId: "PV1_418",
			canonicalCoords: [
				[23.5, 46.7],
				[23.6, 46.8],
				[23.7, 46.9],
			],
			totalLengthKm: 20,
		}),
		snap: () => ({ ...MOCK_SNAP_RESULT }),
	}),
);

const MockDatabaseService = Layer.succeed(
	DatabaseService,
	DatabaseService.of({
		db: {
			insert: () => ({
				values: () => Promise.resolve(undefined),
			}),
			select: () => ({
				from: () => ({
					where: () => ({
						orderBy: () => Promise.resolve([]),
					}),
				}),
			}),
		} as unknown as Database,
		client: {} as Client,
	}),
);

const TestLayer = Layer.merge(MockGeoService, MockDatabaseService);

const provider = makeTestConfig({});

function runTest<A>(effect: Effect.Effect<A, Error, MotionService>) {
	return Effect.runPromise(
		effect.pipe(
			Effect.provide(MotionLive),
			Effect.provide(TestLayer),
			Effect.withConfigProvider(provider),
		),
	);
}

function runTestWithConfig<A>(
	effect: Effect.Effect<A, Error, MotionService>,
	configOverrides: Record<string, string>,
) {
	const cfg = makeTestConfig(configOverrides);
	return Effect.runPromise(
		effect.pipe(
			Effect.provide(MotionLive),
			Effect.provide(TestLayer),
			Effect.withConfigProvider(cfg),
		),
	);
}

describe("MotionService", () => {
	describe("updateAll + getByRoute", () => {
		it("should store and retrieve bus positions for a route", async () => {
			const bus: BusPosition = {
				id: "V123",
				label: "Bus 1",
				licensePlate: "AB-123",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
			};

			const result = await runTest(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus]);
					return yield* motion.getByRoute("PV1_418");
				}),
			);

			expect(result).toHaveLength(1);
			expect(result[0]?.id).toBe("V123");
			expect(result[0]?.latitude).toBe(46.8);
			expect(result[0]?.longitude).toBe(23.6);
		});

		it("should use upstream directionId when provided", async () => {
			const bus: BusPosition = {
				id: "V456",
				label: "Bus 2",
				licensePlate: "CD-456",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
				directionId: 1,
			};

			const result = await runTest(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus]);
					return yield* motion.getByRoute("PV1_418");
				}),
			);

			expect(result[0]?.direction).toBe(BusDirection.Inbound);
			expect(result[0]?.directionComputed).toBe(false);
		});

		it("should return null speed/eta when insufficient history", async () => {
			const bus: BusPosition = {
				id: "V789",
				label: "Bus 3",
				licensePlate: "EF-789",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
			};

			const result = await runTest(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus]);
					return yield* motion.getByRoute("PV1_418");
				}),
			);

			expect(result[0]?.avgSpeedKmH).toBeNull();
			expect(result[0]?.etaMinutes).toBeNull();
			expect(result[0]?.speedProgress).toBe(0);
		});

		it("should calculate remainingDistanceKm for outbound (dir 0)", async () => {
			const bus: BusPosition = {
				id: "V100",
				label: "Bus 4",
				licensePlate: "GH-100",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
				directionId: 0,
			};

			// Mock snap returns projectedKm=5, totalLengthKm=20
			// outbound: remaining = totalLengthKm - projectedKm = 20 - 5 = 15
			const result = await runTest(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus]);
					return yield* motion.getByRoute("PV1_418");
				}),
			);

			expect(result[0]?.direction).toBe(BusDirection.Outbound);
			expect(result[0]?.remainingDistanceKm).toBe(15);
		});

		it("should calculate remainingDistanceKm for inbound (dir 1)", async () => {
			const bus: BusPosition = {
				id: "V200",
				label: "Bus 5",
				licensePlate: "IJ-200",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
				directionId: 1,
			};

			// inbound: remaining = projectedKm = 5
			const result = await runTest(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus]);
					return yield* motion.getByRoute("PV1_418");
				}),
			);

			expect(result[0]?.direction).toBe(BusDirection.Inbound);
			expect(result[0]?.remainingDistanceKm).toBe(5);
		});

		it("should not return buses from other routes", async () => {
			const bus418: BusPosition = {
				id: "V418",
				label: "Bus 418",
				licensePlate: "A",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
			};
			const bus420: BusPosition = {
				id: "V420",
				label: "Bus 420",
				licensePlate: "B",
				latitude: 46.9,
				longitude: 23.7,
				routeId: "PV1_420",
			};

			const result = await runTest(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus418, bus420]);
					return yield* motion.getByRoute("PV1_418");
				}),
			);

			expect(result).toHaveLength(1);
			expect(result[0]?.id).toBe("V418");
		});
	});

	describe("stationary detection", () => {
		it("should mark bus as stationary when not moved for threshold duration", async () => {
			const bus: BusPosition = {
				id: "V300",
				label: "Bus 6",
				licensePlate: "KL-300",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
				directionId: 0,
			};

			// Use a very short stationary threshold (50ms)
			const result = await runTestWithConfig(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					// First update establishes the position
					yield* motion.updateAll([bus]);
					// Wait for stationary threshold to pass
					yield* Effect.sleep("100 millis");
					// Second update at same position (no movement)
					yield* motion.updateAll([bus]);
					return yield* motion.getByRoute("PV1_418");
				}),
				{ STATIONARY_THRESHOLD_MS: "50" },
			);

			expect(result[0]?.direction).toBe(BusDirection.Stationary);
			expect(result[0]?.avgSpeedKmH).toBe(0);
			expect(result[0]?.etaMinutes).toBeNull();
			expect(result[0]?.remainingDistanceKm).toBeNull();
		});

		it("should not mark bus as stationary when it is still moving", async () => {
			const bus1: BusPosition = {
				id: "V400",
				label: "Bus 7",
				licensePlate: "MN-400",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
				directionId: 0,
			};
			const bus2: BusPosition = {
				id: "V400",
				label: "Bus 7",
				licensePlate: "MN-400",
				latitude: 46.81,
				longitude: 23.61,
				routeId: "PV1_418",
			};

			const result = await runTestWithConfig(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus1]);
					yield* Effect.sleep("100 millis");
					// Second update with movement
					yield* motion.updateAll([bus2]);
					return yield* motion.getByRoute("PV1_418");
				}),
				{ STATIONARY_THRESHOLD_MS: "50" },
			);

			expect(result[0]?.direction).not.toBe(BusDirection.Stationary);
		});

		it("should recover from stationary when bus moves again", async () => {
			const bus: BusPosition = {
				id: "V500",
				label: "Bus 8",
				licensePlate: "OP-500",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
				directionId: 0,
			};
			const busMoved: BusPosition = {
				id: "V500",
				label: "Bus 8",
				licensePlate: "OP-500",
				latitude: 46.81,
				longitude: 23.61,
				routeId: "PV1_418",
			};

			const result = await runTestWithConfig(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus]);
					yield* Effect.sleep("100 millis");
					// Stationary
					yield* motion.updateAll([bus]);
					let buses = yield* motion.getByRoute("PV1_418");
					expect(buses[0]?.direction).toBe(BusDirection.Stationary);
					// Now move
					yield* motion.updateAll([busMoved]);
					buses = yield* motion.getByRoute("PV1_418");
					return buses;
				}),
				{ STATIONARY_THRESHOLD_MS: "50" },
			);

			expect(result[0]?.direction).not.toBe(BusDirection.Stationary);
		});

		it("should set direction to unknown when no direction info and not stationary", async () => {
			const bus: BusPosition = {
				id: "V600",
				label: "Bus 9",
				licensePlate: "QR-600",
				latitude: 46.8,
				longitude: 23.6,
				routeId: "PV1_418",
			};

			const result = await runTest(
				Effect.gen(function* () {
					const motion = yield* MotionService;
					yield* motion.updateAll([bus]);
					return yield* motion.getByRoute("PV1_418");
				}),
			);

			expect(result[0]?.direction).toBe(BusDirection.Unknown);
		});
	});
});
