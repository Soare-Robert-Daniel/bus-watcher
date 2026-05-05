# bus-watcher

A bus GPS watcher service built with Bun, Effect, and Drizzle ORM.

## How it works

```mermaid
flowchart TD
    subgraph Startup
        A[index.ts] --> B[Recover motion state from DB]
        A --> C[Load route geometry from GeoJSON]
        A --> D[Start HTTP server :3000]
        A --> E[Start polling stream]
    end

    subgraph Polling Loop ["Polling Loop (every 15s)"]
        E --> F[UpstreamService\nFetch live bus GPS]
        F --> G{Buses found?}
        G -- No --> H[Skip update\nLog 0 positions]
        G -- Yes --> I[MotionService\nSnap to route & compute direction/speed]
        I --> J[Persist pings to SQLite\nkept indefinitely for history]
        I --> K[Update in-memory motion state]
    end

    subgraph API ["HTTP API"]
        L[GET /api/v1/health] --> M[Health check]
        N[GET /api/v1/bus/:route] --> O{Rate limit OK?}
        O -- No --> P[429 Too Many Requests]
        O -- Yes --> Q[Return enriched bus positions\nwith speed, ETA, direction]
        R[GET /api/v1/schema] --> S[OpenAPI 3.0 JSON spec]
    end

    K -.-> Q
    C -.-> I

    style Startup fill:#e8f5e9,stroke:#4caf50
    style Polling\ Loop fill:#e3f2fd,stroke:#2196f3
    style API fill:#fff3e0,stroke:#ff9800
```

## API Endpoints

### `GET /api/v1/health`

Health check endpoint.

**Response** `200`

```json
{ "status": "ok" }
```

---

### `GET /api/v1/bus/:routeNumber`

Returns enriched real-time bus positions for a given route. Supported route numbers: **418**, **420**, **438**.

**Rate limit:** 30 requests per minute per IP (configurable via `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MS` env vars).

**Response** `200`

```json
{
  "buses": [
    {
      "id": "vehicle_123",
      "label": "Bus 42",
      "licensePlate": "B-123-ABC",
      "latitude": 44.4268,
      "longitude": 26.1025,
      "timestamp": "2026-05-05T14:30:00+03:00",
      "routeId": "PV1_418",
      "directionId": 0,
      "directionComputed": true,
      "startTime": "14:00:00",
      "projectedKm": 5.2,
      "remainingDistanceKm": 8.1,
      "avgSpeedKmH": 22.5,
      "speedProgress": 1.0,
      "etaMinutes": 21.6
    }
  ],
  "fetchedAt": "2026-05-05T14:30:15+03:00"
}
```

| Field | Type | Description |
|---|---|---|
| `id` | string | Unique vehicle identifier from upstream |
| `label` | string? | Vehicle label |
| `licensePlate` | string? | License plate number |
| `latitude` | number | Current latitude |
| `longitude` | number | Current longitude |
| `timestamp` | string | ISO 8601 timestamp of last update |
| `routeId` | string | Internal route ID (e.g. `PV1_418`) |
| `directionId` | number\|null | `0` = outbound, `1` = inbound, `null` = unknown |
| `directionComputed` | boolean | `true` if direction was inferred from movement, `false` if from upstream |
| `startTime` | string? | Trip start time |
| `projectedKm` | number\|null | Distance along the canonical route in km |
| `remainingDistanceKm` | number\|null | Remaining distance to end of route in km |
| `avgSpeedKmH` | number\|null | Average speed over the last 5 min window |
| `speedProgress` | number | 0–1 confidence score for speed estimate (1 = enough data) |
| `etaMinutes` | number\|null | Estimated minutes to end of route |
| `fetchedAt` | string | ISO 8601 timestamp of the last upstream poll |

**Error responses:**

| Status | Condition | Body |
|---|---|---|
| `400` | Unknown route number | `{ "error": "Unknown route: 999. Supported: 418, 420, 438" }` |
| `429` | Rate limit exceeded | `{ "error": "Too many requests" }` (includes `Retry-After: 60` header) |
| `500` | Internal error | `{ "error": "Internal server error" }` |

**Example:**

```bash
curl http://localhost:3000/api/v1/bus/418
```

---

### `GET /api/v1/schema`

Returns the full API specification in OpenAPI 3.0.3 JSON format. Useful for generating client SDKs, interactive docs (Swagger UI), or validation.

**Response** `200`

```bash
curl http://localhost:3000/api/v1/schema
```

---

### Other paths

Any unmatched path returns `404`:

```json
{ "error": "Not found" }
```

## Install dependencies

```bash
bun install
```

## Start the server

```bash
bun run index.ts
```

The server starts on port 3000 by default (override with `PORT` env var).

The SQLite database is **auto-created** on startup via `CREATE TABLE IF NOT EXISTS`. It defaults to `./bus-watcher.db` (override with `DATABASE_URL` env var).

## Database management (Drizzle Kit)

```bash
bunx drizzle-kit generate   # generate migration files from schema
bunx drizzle-kit push       # push schema changes directly to DB
bunx drizzle-kit studio     # open Drizzle Studio GUI to browse data
```

## Linting & formatting

```bash
bun run lint        # biome lint (check only)
bun run format      # biome format --write
bun run lint:safe   # biome lint --write (auto-fix)
bun run check       # biome check --write (lint + format)
```

## Project structure

- `index.ts` — entry point, wires up layers and starts the server + polling stream
- `src/api/routes.ts` — HTTP API routes
- `src/db/schema.ts` — Drizzle ORM schema definitions
- `src/db/client.ts` — database client and auto-initialization
- `src/stream/bus-poll.ts` — upstream bus GPS polling stream
- `src/services/` — business logic (Motion, Geo, RateLimit, Upstream)
