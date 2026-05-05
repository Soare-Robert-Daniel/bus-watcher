import { type Client, createClient } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import { Config, Context, Effect, Layer } from "effect";
import * as schema from "./schema.ts";

export type Database = LibSQLDatabase<typeof schema>;

export class DatabaseService extends Context.Tag("DatabaseService")<
	DatabaseService,
	{
		readonly db: Database;
		readonly client: Client;
	}
>() {}

export const DatabaseLive = Layer.scoped(
	DatabaseService,
	Effect.gen(function* () {
		const url = yield* Config.string("DATABASE_URL").pipe(
			Config.withDefault("file:./bus-watcher.db"),
		);

		const client = yield* Effect.acquireRelease(
			Effect.sync(() => createClient({ url })),
			(c) => Effect.sync(() => c.close()),
		);

		const db = drizzle(client, { schema });

		yield* Effect.tryPromise({
			try: () =>
				client.batch(
					[
						`CREATE TABLE IF NOT EXISTS bus_pings (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              entity_id TEXT NOT NULL,
              latitude REAL NOT NULL,
              longitude REAL NOT NULL,
              route_id TEXT NOT NULL,
              created_at TEXT NOT NULL
            )`,
						`CREATE INDEX IF NOT EXISTS idx_bus_pings_route_created ON bus_pings (route_id, created_at)`,
						`CREATE INDEX IF NOT EXISTS idx_bus_pings_entity_created ON bus_pings (entity_id, created_at)`,
					],
					"write",
				),
			catch: (e) => new Error(`Failed to initialize DB: ${e}`),
		});

		yield* Effect.log(`Database connected: ${url}`);

		return { db, client };
	}),
);
