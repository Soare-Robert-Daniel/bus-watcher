import { Config, Effect, Schedule, Stream } from "effect";
import { MotionService } from "../services/MotionService.ts";
import { UpstreamService } from "../services/UpstreamService.ts";

export function makePollStream() {
	return Stream.fromSchedule(Schedule.spaced("15 seconds")).pipe(
		Stream.tap(() => Effect.log("Polling upstream API...")),
		Stream.flatMap(() =>
			Effect.gen(function* () {
				const upstream = yield* UpstreamService;
				const buses = yield* upstream.fetchBuses;
				return buses;
			}).pipe(Effect.catchAll(() => Effect.succeed([]))),
		),
		Stream.tap((buses) =>
			Effect.gen(function* () {
				if (buses.length === 0) return;
				const motion = yield* MotionService;
				yield* motion.updateAll(buses);
			}),
		),
		Stream.tap((buses) =>
			Effect.log(`Processed ${buses.length} bus positions`),
		),
	);
}
