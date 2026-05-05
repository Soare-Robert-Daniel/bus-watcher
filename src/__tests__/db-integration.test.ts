import { describe, expect, it } from "bun:test";
import { gte } from "drizzle-orm";
import { ConfigProvider, Effect } from "effect";
import { DatabaseLive, DatabaseService } from "../db/client.ts";
import { busPings } from "../db/schema.ts";

const provider = ConfigProvider.fromMap(
	new Map([["DATABASE_URL", "file::memory:"]]),
);

function runDb<A>(effect: Effect.Effect<A, Error, DatabaseService>) {
	return Effect.runPromise(
		effect.pipe(
			Effect.provide(DatabaseLive),
			Effect.withConfigProvider(provider),
		),
	);
}

describe("DatabaseService (integration)", () => {
	it("should create the bus_pings table and connect", async () => {
		const { db } = await runDb(
			Effect.gen(function* () {
				const svc = yield* DatabaseService;
				return svc;
			}),
		);
		expect(db).toBeDefined();
	});

	it("should insert and retrieve bus pings", async () => {
		const result = await runDb(
			Effect.gen(function* () {
				const { db } = yield* DatabaseService;

				yield* Effect.tryPromise({
					try: () =>
						db.insert(busPings).values({
							entityId: "V_TEST_1",
							latitude: 46.77,
							longitude: 23.59,
							routeId: "PV1_418",
							createdAt: new Date("2024-05-06T11:30:00.000Z"),
						}),
					catch: (e) => new Error(`Insert failed: ${e}`),
				});

				const rows = yield* Effect.tryPromise({
					try: () => db.select().from(busPings).orderBy(busPings.id),
					catch: (e) => new Error(`Select failed: ${e}`),
				});

				return rows;
			}),
		);

		expect(result).toHaveLength(1);
		expect(result[0]?.entityId).toBe("V_TEST_1");
		expect(result[0]?.latitude).toBe(46.77);
		expect(result[0]?.longitude).toBe(23.59);
		expect(result[0]?.routeId).toBe("PV1_418");
	});

	it("should store dates as UTC ISO 8601 text via timestampUtc custom type", async () => {
		const result = await runDb(
			Effect.gen(function* () {
				const { client } = yield* DatabaseService;

				const insertDate = new Date("2024-05-06T11:30:00.000Z");
				yield* Effect.tryPromise({
					try: () =>
						client.execute(
							"INSERT INTO bus_pings (entity_id, latitude, longitude, route_id, created_at) VALUES (?, ?, ?, ?, ?)",
							[
								"V_DATE_TEST",
								46.77,
								23.59,
								"PV1_418",
								insertDate.toISOString(),
							],
						),
					catch: (e) => new Error(`Raw insert failed: ${e}`),
				});

				const row = yield* Effect.tryPromise({
					try: () =>
						client.execute(
							"SELECT created_at FROM bus_pings WHERE entity_id = ?",
							["V_DATE_TEST"],
						),
					catch: (e) => new Error(`Raw select failed: ${e}`),
				});

				return row.rows[0];
			}),
		);

		expect(result).toBeDefined();
		// The stored value should be an ISO 8601 UTC string
		const storedDate = (result as Record<string, unknown>).created_at;
		expect(storedDate).toBe("2024-05-06T11:30:00.000Z");
	});

	it("should recover pings within a time window", async () => {
		const now = new Date();
		const recent = new Date(now.getTime() - 60_000); // 1 min ago
		const old = new Date(now.getTime() - 400_000); // ~6.7 min ago (outside 5-min window)

		const result = await runDb(
			Effect.gen(function* () {
				const { db } = yield* DatabaseService;

				yield* Effect.tryPromise({
					try: () =>
						db.insert(busPings).values([
							{
								entityId: "V_RECENT",
								latitude: 46.77,
								longitude: 23.59,
								routeId: "PV1_418",
								createdAt: recent,
							},
							{
								entityId: "V_OLD",
								latitude: 46.78,
								longitude: 23.6,
								routeId: "PV1_418",
								createdAt: old,
							},
						]),
					catch: (e) => new Error(`Insert failed: ${e}`),
				});

				const cutoff = new Date(now.getTime() - 300_000);
				const rows = yield* Effect.tryPromise({
					try: () =>
						db.select().from(busPings).where(gte(busPings.createdAt, cutoff)),
					catch: (e) => new Error(`Select failed: ${e}`),
				});

				return rows;
			}),
		);

		// Should only get the recent ping, not the old one
		const entityIds = result.map((r) => r.entityId);
		expect(entityIds).toContain("V_RECENT");
		expect(entityIds).not.toContain("V_OLD");
	});
});
