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
		const userAgent = yield* Config.string("UPSTREAM_USER_AGENT").pipe(
			Config.withDefault(
				"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
			),
		);
		const timeoutSeconds = yield* Config.string("UPSTREAM_TIMEOUT_S").pipe(
			Config.withDefault("10"),
		);
		const useCurl = yield* Config.boolean("UPSTREAM_USE_CURL").pipe(
			Config.withDefault(false),
		);

		const fetchViaCurl = async (): Promise<unknown> => {
			const proc = Bun.spawn(
				[
					"curl",
					"-sS",
					"--fail-with-body",
					"--max-time",
					timeoutSeconds,
					"-H",
					`User-Agent: ${userAgent}`,
					"-H",
					"Accept: application/json",
					url,
				],
				{ stdout: "pipe", stderr: "pipe" },
			);
			const [body, errOut, exitCode] = await Promise.all([
				new Response(proc.stdout).text(),
				new Response(proc.stderr).text(),
				proc.exited,
			]);
			if (exitCode !== 0) {
				throw new Error(
					`curl exited ${exitCode}: ${errOut.trim() || body.trim() || "no output"}`,
				);
			}
			try {
				return JSON.parse(body);
			} catch (e) {
				throw new Error(`Upstream JSON parse failed: ${e}`);
			}
		};

		const fetchViaFetch = async (): Promise<unknown> => {
			const controller = new AbortController();
			const t = setTimeout(
				() => controller.abort(),
				Number(timeoutSeconds) * 1000,
			);
			try {
				const response = await fetch(url, {
					headers: { Accept: "application/json", "User-Agent": userAgent },
					signal: controller.signal,
				});
				if (!response.ok) {
					throw new Error(`Upstream returned ${response.status}`);
				}
				return await response.json();
			} finally {
				clearTimeout(t);
			}
		};

		yield* Effect.log(
			`UpstreamService initialized (transport: ${useCurl ? "curl" : "fetch"})`,
		);

		const fetchBuses = Effect.gen(function* () {
			const json = yield* Effect.tryPromise({
				try: () => (useCurl ? fetchViaCurl() : fetchViaFetch()),
				catch: (e) =>
					e instanceof Error ? e : new Error(`Upstream fetch failed: ${e}`),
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
