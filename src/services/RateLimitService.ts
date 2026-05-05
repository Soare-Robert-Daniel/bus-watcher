import { Config, Context, Effect, Layer, SynchronizedRef } from "effect";

interface RateLimitEntry {
	count: number;
	windowStart: number;
}

export class RateLimitService extends Context.Tag("RateLimitService")<
	RateLimitService,
	{
		readonly check: (ip: string) => Effect.Effect<boolean>;
	}
>() {}

export const RateLimitLive = Layer.effect(
	RateLimitService,
	Effect.gen(function* () {
		const maxRequests = yield* Config.integer("RATE_LIMIT_MAX").pipe(
			Config.withDefault(30),
		);
		const windowMs = yield* Config.integer("RATE_LIMIT_WINDOW_MS").pipe(
			Config.withDefault(60_000),
		);

		const ref = yield* SynchronizedRef.make(new Map<string, RateLimitEntry>());

		const prune = (map: Map<string, RateLimitEntry>, now: number) => {
			for (const [ip, entry] of map) {
				if (now - entry.windowStart > windowMs) {
					map.delete(ip);
				}
			}
		};

		const check = (ip: string) =>
			SynchronizedRef.updateAndGet(ref, (map) => {
				const now = Date.now();
				prune(map, now);

				const entry = map.get(ip);
				if (!entry || now - entry.windowStart > windowMs) {
					map.set(ip, { count: 1, windowStart: now });
					return map;
				}

				entry.count += 1;
				return map;
			}).pipe(
				Effect.map((map) => {
					const entry = map.get(ip);
					if (!entry) return true;
					return entry.count <= maxRequests;
				}),
			);

		return { check };
	}),
);
