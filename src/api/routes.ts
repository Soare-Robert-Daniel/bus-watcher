import { Effect, Runtime } from "effect";
import type { EnrichedBusResponse } from "../lib/types.ts";
import { GeoService } from "../services/GeoService.ts";
import { MotionService } from "../services/MotionService.ts";
import { RateLimitService } from "../services/RateLimitService.ts";
import { openApiSpec } from "./openapi.ts";

const ROUTE_NUMBER_TO_ID: Record<string, string> = {
	"418": "PV1_418",
	"420": "PV1_420",
	"438": "PV1_438",
};

function getRemoteIp(request: Request): string {
	const forwarded = request.headers.get("x-forwarded-for");
	if (forwarded) {
		return forwarded.split(",")[0]?.trim() ?? "";
	}
	return "unknown";
}

export function createHandler(
	runtime: Runtime.Runtime<MotionService | RateLimitService | GeoService>,
): (request: Request) => Promise<Response> {
	const runPromise = Runtime.runPromise(runtime);

	return (request: Request) => {
		const url = new URL(request.url);

		// Health check
		if (url.pathname === "/api/v1/health") {
			return Promise.resolve(Response.json({ status: "ok" }));
		}

		// OpenAPI schema
		if (url.pathname === "/api/v1/schema") {
			return Promise.resolve(Response.json(openApiSpec));
		}

		// GeoJSON routes: GET /api/v1/routes/geojson
		if (url.pathname === "/api/v1/routes/geojson") {
			return runPromise(
				Effect.gen(function* () {
					const geo = yield* GeoService;
					const collection = yield* geo.getGeoJson();
					return new Response(JSON.stringify(collection), {
						headers: {
							"Content-Type": "application/json",
							"Cache-Control": "public, max-age=86400",
						},
					});
				}),
			).catch(
				() =>
					new Response(JSON.stringify({ error: "GeoJSON data unavailable" }), {
						status: 503,
						headers: { "Content-Type": "application/json" },
					}),
			);
		}

		// All bus data: GET /api/v1/buses
		if (url.pathname === "/api/v1/buses") {
			const ip = getRemoteIp(request);

			return runPromise(
				Effect.gen(function* () {
					const rateLimit = yield* RateLimitService;
					const allowed = yield* rateLimit.check(ip);
					if (!allowed) {
						return new Response(
							JSON.stringify({ error: "Too many requests" }),
							{
								status: 429,
								headers: {
									"Content-Type": "application/json",
									"Retry-After": "60",
								},
							},
						);
					}

					const motion = yield* MotionService;
					const buses = yield* motion.getAll();
					const fetchedAt = motion.fetchedAt();

					const body: EnrichedBusResponse = { buses, fetchedAt };
					return new Response(JSON.stringify(body), {
						headers: {
							"Content-Type": "application/json",
							"Cache-Control": "no-cache",
						},
					});
				}),
			).catch(
				() =>
					new Response(JSON.stringify({ error: "Internal server error" }), {
						status: 500,
						headers: { "Content-Type": "application/json" },
					}),
			);
		}

		// Bus data endpoint: GET /api/v1/bus/:routeNumber
		const busMatch = url.pathname.match(/^\/api\/v1\/bus\/(\d+)$/);
		if (busMatch) {
			const routeNumber = busMatch[1];
			const routeId = ROUTE_NUMBER_TO_ID[routeNumber];
			if (!routeId) {
				return Promise.resolve(
					Response.json(
						{
							error: `Unknown route: ${routeNumber}. Supported: 418, 420, 438`,
						},
						{ status: 400 },
					),
				);
			}

			const ip = getRemoteIp(request);

			return runPromise(
				Effect.gen(function* () {
					const rateLimit = yield* RateLimitService;
					const allowed = yield* rateLimit.check(ip);
					if (!allowed) {
						return new Response(
							JSON.stringify({ error: "Too many requests" }),
							{
								status: 429,
								headers: {
									"Content-Type": "application/json",
									"Retry-After": "60",
								},
							},
						);
					}

					const motion = yield* MotionService;
					const buses = yield* motion.getByRoute(routeId);
					const fetchedAt = motion.fetchedAt();

					const body: EnrichedBusResponse = { buses, fetchedAt };
					return new Response(JSON.stringify(body), {
						headers: {
							"Content-Type": "application/json",
							"Cache-Control": "no-cache",
						},
					});
				}),
			).catch(
				() =>
					new Response(JSON.stringify({ error: "Internal server error" }), {
						status: 500,
						headers: { "Content-Type": "application/json" },
					}),
			);
		}

		return Promise.resolve(
			Response.json({ error: "Not found" }, { status: 404 }),
		);
	};
}
