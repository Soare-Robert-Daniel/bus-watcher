import { Config, Effect, Layer, Stream } from "effect";
import { createHandler } from "./src/api/routes.ts";
import { DatabaseLive } from "./src/db/client.ts";
import { GeoLive } from "./src/services/GeoService.ts";
import { MotionLive, MotionService } from "./src/services/MotionService.ts";
import {
	RateLimitLive,
	type RateLimitService,
} from "./src/services/RateLimitService.ts";
import { UpstreamLive } from "./src/services/UpstreamService.ts";
import { makePollStream } from "./src/stream/bus-poll.ts";

// MotionLive requires DatabaseService + GeoService
// RateLimitLive, UpstreamLive have no deps
// Provide deps to MotionLive, then merge all independent layers
const AppLive = Layer.merge(
	Layer.provide(MotionLive, Layer.merge(DatabaseLive, GeoLive)),
	Layer.merge(Layer.merge(RateLimitLive, UpstreamLive), GeoLive),
);

const program = Effect.gen(function* () {
	const port = yield* Config.integer("PORT").pipe(Config.withDefault(3000));

	// Recover motion state from DB before starting
	const motion = yield* MotionService;
	yield* motion.recoverFromDb;

	// Build runtime for the API handler (runs Effects outside the main fiber)
	const runtime = yield* Effect.runtime<
		MotionService | RateLimitService | GeoService
	>();

	// Start the polling stream in the background
	const stream = makePollStream();
	yield* stream.pipe(Stream.runDrain, Effect.fork);

	yield* Effect.log(`Starting Bun server on port ${port}`);

	// Start HTTP server
	Bun.serve({
		port,
		fetch: createHandler(runtime),
	});

	yield* Effect.log(`Bus watcher server running on http://localhost:${port}`);

	// Keep the main fiber alive
	yield* Effect.never;
});

Effect.runPromise(program.pipe(Effect.provide(AppLive))).catch((e) => {
	console.error("Fatal:", e);
	process.exit(1);
});
