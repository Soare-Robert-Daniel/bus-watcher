import { describe, expect, it } from "bun:test";
import { ConfigProvider, Effect } from "effect";
import {
	RateLimitLive,
	RateLimitService,
} from "../services/RateLimitService.ts";

function makeTestConfig(overrides: Record<string, string>) {
	return ConfigProvider.fromMap(new Map(Object.entries(overrides)));
}

describe("RateLimitService", () => {
	it("should allow the first request from an IP", async () => {
		const provider = makeTestConfig({
			RATE_LIMIT_MAX: "3",
			RATE_LIMIT_WINDOW_MS: "60000",
		});

		const allowed = await Effect.runPromise(
			Effect.gen(function* () {
				const rl = yield* RateLimitService;
				return yield* rl.check("1.2.3.4");
			}).pipe(
				Effect.provide(RateLimitLive),
				Effect.withConfigProvider(provider),
			),
		);

		expect(allowed).toBe(true);
	});

	it("should allow requests up to the limit", async () => {
		const provider = makeTestConfig({
			RATE_LIMIT_MAX: "3",
			RATE_LIMIT_WINDOW_MS: "60000",
		});

		const results = await Effect.runPromise(
			Effect.gen(function* () {
				const rl = yield* RateLimitService;
				const r1 = yield* rl.check("1.2.3.4");
				const r2 = yield* rl.check("1.2.3.4");
				const r3 = yield* rl.check("1.2.3.4");
				return [r1, r2, r3];
			}).pipe(
				Effect.provide(RateLimitLive),
				Effect.withConfigProvider(provider),
			),
		);

		expect(results).toEqual([true, true, true]);
	});

	it("should reject requests beyond the limit", async () => {
		const provider = makeTestConfig({
			RATE_LIMIT_MAX: "2",
			RATE_LIMIT_WINDOW_MS: "60000",
		});

		const results = await Effect.runPromise(
			Effect.gen(function* () {
				const rl = yield* RateLimitService;
				yield* rl.check("1.2.3.4");
				yield* rl.check("1.2.3.4");
				return yield* rl.check("1.2.3.4");
			}).pipe(
				Effect.provide(RateLimitLive),
				Effect.withConfigProvider(provider),
			),
		);

		expect(results).toBe(false);
	});

	it("should track different IPs independently", async () => {
		const provider = makeTestConfig({
			RATE_LIMIT_MAX: "1",
			RATE_LIMIT_WINDOW_MS: "60000",
		});

		const results = await Effect.runPromise(
			Effect.gen(function* () {
				const rl = yield* RateLimitService;
				const r1 = yield* rl.check("1.1.1.1");
				const r2 = yield* rl.check("2.2.2.2");
				return [r1, r2];
			}).pipe(
				Effect.provide(RateLimitLive),
				Effect.withConfigProvider(provider),
			),
		);

		expect(results).toEqual([true, true]);
	});
});
