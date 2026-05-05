import { Config, Context, Effect, Layer, Schema } from "effect";
import { RawApiResponseSchema } from "../lib/schemas.ts";
import type { BusPosition } from "../lib/types.ts";

const TRACKED_ROUTE_IDS = new Set(["PV1_418", "PV1_420", "PV1_438"]);

export class UpstreamService extends Context.Tag("UpstreamService")<
	UpstreamService,
	{
		readonly fetchBuses: Effect.Effect<BusPosition[], Error>;
	}
>() {}

export const UpstreamLive = Layer.effect(
	UpstreamService,
	Effect.gen(function* () {
		const url = yield* Config.string("UPSTREAM_URL").pipe(
			Config.withDefault("https://maps.mo-bi.ro/api/busData"),
		);

		const fetchBuses = Effect.gen(function* () {
			const response = yield* Effect.tryPromise({
				try: () => fetch(url, { headers: { Accept: "application/json" } }),
				catch: (e) => new Error(`Upstream fetch failed: ${e}`),
			});

			if (!response.ok) {
				return yield* Effect.fail(
					new Error(`Upstream returned ${response.status}`),
				);
			}

			const json = yield* Effect.tryPromise({
				try: () => response.json(),
				catch: (e) => new Error(`Upstream JSON parse failed: ${e}`),
			});

			const decoded = yield* Schema.decodeUnknown(RawApiResponseSchema)(
				json,
			).pipe(
				Effect.mapError((e) => new Error(`Upstream schema invalid: ${e}`)),
			);

			const buses: BusPosition[] = [];
			for (const entry of decoded) {
				const trip = entry.vehicle.trip;
				const routeId = trip?.routeId;
				if (!routeId) continue;
				if (!TRACKED_ROUTE_IDS.has(routeId)) continue;

				const inner = entry.vehicle.vehicle;
				buses.push({
					id: entry.id,
					label: inner?.label ?? "",
					licensePlate: inner?.licensePlate ?? "",
					latitude: entry.vehicle.position.latitude,
					longitude: entry.vehicle.position.longitude,
					routeId,
					directionId:
						typeof trip?.directionId === "number"
							? trip.directionId
							: undefined,
					startTime: trip?.startTime ?? undefined,
				});
			}

			return buses;
		}).pipe(
			Effect.tapError((e) => Effect.logWarning(`Upstream error: ${e.message}`)),
		);

		return { fetchBuses };
	}),
);
