export const openApiSpec = {
	openapi: "3.0.3",
	info: {
		title: "Bus Watcher API",
		description:
			"Real-time bus GPS tracking service. Polls upstream transit data every 15 seconds, snaps positions to route geometry, and computes direction, speed, and ETA.",
		version: "1.0.0",
	},
	servers: [
		{ url: "https://robertsoare.xyz/bus-watcher", description: "Production" },
		{ url: "http://localhost:3000", description: "Local development" },
	],
	paths: {
		"/api/v1/health": {
			get: {
				summary: "Health check",
				description: "Returns the service health status.",
				tags: ["Health"],
				responses: {
					"200": {
						description: "Service is healthy",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/HealthResponse" },
							},
						},
					},
				},
			},
		},
		"/api/v1/buses": {
			get: {
				summary: "Get all bus positions",
				description:
					"Returns enriched real-time bus positions across all tracked routes (418, 420, 438) with computed direction, speed, and ETA. Rate limited to 30 requests/minute per IP.",
				tags: ["Bus"],
				responses: {
					"200": {
						description: "Enriched bus positions for all routes",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/EnrichedBusResponse" },
							},
						},
					},
					"429": {
						description: "Rate limit exceeded",
						headers: {
							"Retry-After": {
								schema: { type: "integer" },
								description: "Seconds until the rate limit window resets",
							},
						},
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/ErrorResponse" },
								example: { error: "Too many requests" },
							},
						},
					},
					"500": {
						description: "Internal server error",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/ErrorResponse" },
							},
						},
					},
				},
			},
		},
		"/api/v1/bus/{routeNumber}": {
			get: {
				summary: "Get bus positions for a route",
				description:
					"Returns enriched real-time bus positions with computed direction, speed, and ETA for the specified route. Rate limited to 30 requests/minute per IP.",
				tags: ["Bus"],
				parameters: [
					{
						name: "routeNumber",
						in: "path",
						required: true,
						description: "Route number (418, 420, or 438)",
						schema: { type: "integer", enum: [418, 420, 438] },
					},
				],
				responses: {
					"200": {
						description: "Enriched bus positions",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/EnrichedBusResponse" },
							},
						},
					},
					"400": {
						description: "Unknown route number",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/ErrorResponse" },
								example: {
									error: "Unknown route: 999. Supported: 418, 420, 438",
								},
							},
						},
					},
					"429": {
						description: "Rate limit exceeded",
						headers: {
							"Retry-After": {
								schema: { type: "integer" },
								description: "Seconds until the rate limit window resets",
							},
						},
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/ErrorResponse" },
								example: { error: "Too many requests" },
							},
						},
					},
					"500": {
						description: "Internal server error",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/ErrorResponse" },
							},
						},
					},
				},
			},
		},
		"/api/v1/routes/geojson": {
			get: {
				summary: "Get route geometry",
				description:
					"Returns GeoJSON FeatureCollection containing the raw route geometries for the tracked routes (418, 420, 438). Cached on disk and refreshed daily.",
				tags: ["Routes"],
				responses: {
					"200": {
						description:
							"GeoJSON FeatureCollection with tracked route geometries",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/GeoJsonCollection" },
							},
						},
					},
					"503": {
						description: "GeoJSON data unavailable",
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/ErrorResponse" },
							},
						},
					},
				},
			},
		},
		"/api/v1/schema": {
			get: {
				summary: "OpenAPI schema",
				description:
					"Returns this API specification in OpenAPI 3.0.3 JSON format.",
				tags: ["Meta"],
				responses: {
					"200": {
						description: "OpenAPI specification",
						content: {
							"application/json": {
								schema: {
									type: "object",
									description: "OpenAPI 3.0.3 specification",
								},
							},
						},
					},
				},
			},
		},
	},
	components: {
		schemas: {
			HealthResponse: {
				type: "object",
				properties: {
					status: { type: "string", example: "ok" },
				},
				required: ["status"],
			},
			EnrichedBusPosition: {
				type: "object",
				properties: {
					id: {
						type: "string",
						description: "Unique vehicle identifier from upstream",
					},
					label: { type: "string", description: "Vehicle label" },
					licensePlate: { type: "string", description: "License plate number" },
					latitude: { type: "number", description: "Current latitude" },
					longitude: { type: "number", description: "Current longitude" },
					timestamp: {
						type: "string",
						format: "date-time",
						description: "ISO 8601 timestamp of last update",
					},
					routeId: {
						type: "string",
						description: "Internal route ID (e.g. PV1_418)",
					},
					direction: {
						type: "string",
						description:
							'Bus direction/status: "outbound" = tur, "inbound" = retur, "stationary" = not moving for 10+ min, "unknown" = direction not yet determined',
						enum: ["outbound", "inbound", "stationary", "unknown"],
					},
					directionComputed: {
						type: "boolean",
						description:
							"true if direction was inferred from movement, false if from upstream",
					},
					startTime: { type: "string", description: "Trip start time" },
					projectedKm: {
						type: "number",
						nullable: true,
						description: "Distance along the canonical route in km",
					},
					remainingDistanceKm: {
						type: "number",
						nullable: true,
						description: "Remaining distance to end of route in km",
					},
					avgSpeedKmH: {
						type: "number",
						nullable: true,
						description: "Average speed over the last 5 min window",
					},
					speedProgress: {
						type: "number",
						minimum: 0,
						maximum: 1,
						description:
							"Confidence score for speed estimate (1 = enough data)",
					},
					etaMinutes: {
						type: "number",
						nullable: true,
						description: "Estimated minutes to end of route",
					},
				},
				required: [
					"id",
					"latitude",
					"longitude",
					"timestamp",
					"routeId",
					"direction",
					"directionComputed",
					"speedProgress",
				],
			},
			EnrichedBusResponse: {
				type: "object",
				properties: {
					buses: {
						type: "array",
						items: { $ref: "#/components/schemas/EnrichedBusPosition" },
					},
					fetchedAt: {
						type: "string",
						format: "date-time",
						description: "ISO 8601 timestamp of the last upstream poll",
					},
				},
				required: ["buses", "fetchedAt"],
			},
			ErrorResponse: {
				type: "object",
				properties: {
					error: { type: "string" },
				},
				required: ["error"],
			},
			GeoJsonCollection: {
				type: "object",
				description:
					"GeoJSON FeatureCollection containing tracked route geometries",
				properties: {
					type: {
						type: "string",
						enum: ["FeatureCollection"],
					},
					features: {
						type: "array",
						items: { $ref: "#/components/schemas/GeoJsonFeature" },
					},
				},
				required: ["type", "features"],
			},
			GeoJsonFeature: {
				type: "object",
				description: "GeoJSON Feature with route LineString geometry",
				properties: {
					type: { type: "string", enum: ["Feature"] },
					properties: {
						type: "object",
						properties: {
							route_id: { type: "string", description: "Internal route ID" },
						},
					},
					geometry: { $ref: "#/components/schemas/GeoJsonLineString" },
				},
				required: ["type", "properties", "geometry"],
			},
			GeoJsonLineString: {
				type: "object",
				description: "GeoJSON LineString geometry",
				properties: {
					type: { type: "string", enum: ["LineString"] },
					coordinates: {
						type: "array",
						items: {
							type: "array",
							items: { type: "number" },
							description: "[longitude, latitude] coordinate pair",
						},
						description: "Array of [lng, lat] coordinate pairs",
					},
				},
				required: ["type", "coordinates"],
			},
		},
	},
	tags: [
		{ name: "Health", description: "Service health checks" },
		{ name: "Bus", description: "Real-time bus position data" },
		{ name: "Routes", description: "Route geometry data" },
		{ name: "Meta", description: "API metadata and schema" },
	],
} as const;
