# AGENTS.md

## Project Overview

**bus-watcher** is a real-time bus GPS tracking backend that polls an upstream transit API every 15 seconds, snaps bus positions to route geometry, and computes direction, speed, remaining distance, and ETA. It serves enriched bus data via a REST API.

## Tech Stack

- **Runtime**: Bun (not Node.js) — use `bun` for running, `Bun.serve` for HTTP
- **Language**: TypeScript (strict mode, ESM, `verbatimModuleSyntax`)
- **Framework**: Effect-TS v3 — all services, layers, streams, and error handling use Effect
- **Database**: SQLite via `@libsql/client` + Drizzle ORM (schema in `src/db/schema.ts`)
- **Geospatial**: `@turf/turf` for snapping positions to route lines, distance/bearing calculations
- **Linting/Formatting**: Biome (not ESLint/Prettier) — tab indentation, double quotes

## Commands

| Task | Command |
|---|---|
| Run the server | `bun run index.ts` |
| Lint | `bun run lint` |
| Format | `bun run format` |
| Lint + fix | `bun run lint:safe` |
| Full check (lint + format) | `bun run check` |
| Run tests | `bun run test` |
| Run tests with coverage | `bun run test:coverage` |
| Run tests in watch mode | `bun run test:watch` |
| DB migrations | `bunx drizzle-kit generate` / `bunx drizzle-kit migrate` |

## Architecture

```
index.ts              ← Entry point: assembles layers, starts Bun.serve + polling stream
src/
  api/
    routes.ts         ← HTTP handler (health, bus data, OpenAPI schema)
    openapi.ts        ← Static OpenAPI 3.0.3 spec
  db/
    client.ts         ← DatabaseService (Effect Layer, libSQL + Drizzle)
    schema.ts         ← Drizzle table definitions (busPings)
  lib/
    schemas.ts        ← Effect Schema definitions for upstream API validation
    types.ts          ← Shared TypeScript interfaces (BusPosition, EnrichedBusPosition, etc.)
    time.ts           ← Timezone-aware ISO 8601 formatting
  services/
    UpstreamService   ← Fetches & decodes raw bus data from external API
    GeoService        ← Loads GeoJSON route geometry, provides snap-to-route
    MotionService     ← Core: direction detection, speed tracking, DB persistence, state recovery
    RateLimitService  ← Per-IP rate limiting (configurable window/count)
  stream/
    bus-poll.ts       ← Effect Stream that polls upstream on a 15s schedule
  __tests__/
    time.test.ts      ← Pure function tests for toOffsetISO
    schemas.test.ts   ← Effect Schema decode/reject tests
    rate-limit.test.ts ← RateLimitService behavior tests
    geo.test.ts       ← GeoService tests with mocked fetch
    motion.test.ts    ← MotionService tests with mocked deps
    routes.test.ts    ← HTTP handler tests with mocked service layers
    db-integration.test.ts ← Real in-memory SQLite integration tests
```

## Testing

Tests use Bun's built-in test runner (`bun:test`) with `describe`/`it` blocks.

### Test Strategy

- **Unit tests**: Test service behavior through public APIs using `Layer.succeed` to mock dependencies (GeoService, DatabaseService, fetch)
- **Integration tests**: Use real in-memory SQLite (`file::memory:`) via `DatabaseLive` to test actual DB operations (schema, inserts, custom types)
- **No source modifications for testability** — internal functions are tested through their enclosing service's public interface

### Effect-TS Testing Patterns

Override `Config` per-test using `ConfigProvider.fromMap` (never mutate `process.env`):
```ts
const provider = ConfigProvider.fromMap(
  new Map([["RATE_LIMIT_MAX", "3"], ["RATE_LIMIT_WINDOW_MS", "1000"]]),
);
const result = await Effect.runPromise(
  someEffect.pipe(Effect.provide(SomeLive), Effect.withConfigProvider(provider)),
);
```

Mock services with `Layer.succeed`:
```ts
const MockGeoService = Layer.succeed(GeoService, GeoService.of({
  getRoute: () => undefined,
  snap: () => ({ projectedKm: 1.5, index: 0, tangent: [1, 0] as [number, number] }),
}));
```

Build a runtime from layers for HTTP handler tests:
```ts
const runtime = await Effect.runPromise(
  Effect.gen(function* () {
    return yield* Effect.runtime<ServiceA | ServiceB>();
  }).pipe(Effect.provide(Layer.merge(MockA, BLive)), Effect.withConfigProvider(provider)),
);
const handler = createHandler(runtime);
```

### TDD Conventions

- **Arrange-Act-Assert** structure in every test
- **Descriptive naming**: `it("should X when Y")`
- **One behavior per test** — avoid testing multiple unrelated behaviors in a single `it` block
- **Test behavior, not implementation** — do not export internal functions just for testing

## Effect-TS Patterns

This project uses Effect-TS extensively. Follow these patterns:

### Services as Tagged Context

```ts
export class MyService extends Context.Tag("MyService")<MyService, { /* interface */ }>() {}
```

### Layers for Dependency Injection

```ts
// Layer.effect for services with no cleanup
export const MyLive = Layer.effect(MyService, Effect.gen(function* () { ... }));

// Layer.scoped for resources needing cleanup (e.g. DB connections)
export const MyLive = Layer.scoped(MyService, Effect.gen(function* () { ... }));
```

### Composing Layers

```ts
// Merge independent layers
Layer.merge(LayerA, LayerB)

// Provide dependencies
Layer.provide(ServiceThatNeedsA, ALive)
```

### SynchronizedRef for Concurrent State

All mutable in-memory state uses `SynchronizedRef` (not plain `Ref`) to ensure safe concurrent updates:
```ts
const ref = yield* SynchronizedRef.make(initialValue);
yield* SynchronizedRef.update(ref, (current) => newValue);
const value = yield* SynchronizedRef.get(ref);
```

### Streams

Polling uses `Stream.fromSchedule` + `Stream.flatMap` + `Stream.tap`. Errors in the upstream fetch are caught and produce empty arrays so the stream never dies.

### Config

Environment-based configuration uses `Config.string("ENV_VAR").pipe(Config.withDefault(fallback))`.

## Coding Conventions

- **Indentation**: Tabs (enforced by Biome)
- **Quotes**: Double quotes for JS/TS strings (enforced by Biome)
- **Imports**: Organized automatically by Biome (`assist.actions.source.organizeImports: "on"`)
- **Module style**: ESM with `verbatimModuleSyntax` — use `import type` for type-only imports
- **File extensions**: Include `.ts` extension in relative imports
- **Error handling**: Use `Effect.tryPromise` for promise-ification, `Effect.catchAll` / `Effect.catchTag` for recovery; never throw
- **Logging**: Use `Effect.log`, `Effect.logWarning` — not `console.log`
- **Dates**: Store as UTC ISO 8601 in DB (via Drizzle custom type); format with timezone offset for API responses using `toOffsetISO()`
- **Schema validation**: Use `Schema.decodeUnknown` from Effect Schema for external data (upstream API)

## API Routes

| Method | Path | Description |
|---|---|---|
| GET | `/api/v1/health` | Health check |
| GET | `/api/v1/bus/:routeNumber` | Enriched bus positions (418, 420, 438) |
| GET | `/api/v1/schema` | OpenAPI 3.0.3 JSON spec |

## Key Constants

| Constant | Value | Purpose |
|---|---|---|
| `SPEED_HISTORY_WINDOW_MS` | 300,000 (5 min) | Speed calculation sliding window |
| `MIN_SPEED_DATA_MS` | 60,000 (1 min) | Minimum data before speed estimate is valid |
| `MIN_MOVEMENT_KM` | 0.02 | Minimum bus movement to process direction |
| `MIN_DIRECTION_SCORE` | 0.15 | Dot-product threshold for direction classification |
| Poll interval | 15 seconds | `Schedule.spaced("15 seconds")` |
| Stationary threshold | 600,000 ms (10 min) | Configurable via `STATIONARY_THRESHOLD_MS` |
| Rate limit | 30 req/min per IP | Configurable via `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` |

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | 3000 | HTTP server port |
| `DATABASE_URL` | `file:./bus-watcher.db` | libSQL connection string |
| `UPSTREAM_URL` | `https://maps.mo-bi.ro/api/busData` | External bus GPS API |
| `GEOJSON_URL` | `https://maps.mo-bi.ro/data/layers/routes_iun2024.geojson` | Route geometry |
| `TZ` | `Europe/Bucharest` | Timezone for API response timestamps |
| `RATE_LIMIT_MAX` | 30 | Max requests per window per IP |
| `RATE_LIMIT_WINDOW_MS` | 60,000 | Rate limit window in ms |
| `STATIONARY_THRESHOLD_MS` | 600,000 | Time without movement before bus is marked stationary (10 min) |

## Database

- **Engine**: SQLite via libSQL (Turso-compatible)
- **ORM**: Drizzle with `customType` for Date ↔ ISO 8601 text conversion
- **Schema**: Single `bus_pings` table with indexes on `(route_id, created_at)` and `(entity_id, created_at)`
- **Migrations**: Use `drizzle-kit generate` / `drizzle-kit migrate`; config in `drizzle.config.ts`
- **Recovery**: On startup, `MotionService.recoverFromDb` loads the last 5 minutes of pings to rebuild motion state

## Direction Detection Algorithm

1. Route geometry is normalized to a canonical direction (south-to-north by longitude)
2. Bus position is snapped to the route line via `turf.nearestPointOnLine`
3. The tangent vector at the snapped point is computed from consecutive route coordinates
4. The bus's movement vector (previous → current GPS) is compared against the tangent via dot product:
   - Dot > 0.15 → direction 0 (outbound/tur)
   - Dot < -0.15 → direction 1 (inbound/retur)
   - Otherwise → keep previous direction or API-provided value

## Best Practices

1. **Never use `console.log`** — use `Effect.log` / `Effect.logWarning` for structured logging
2. **Never throw exceptions** — use Effect error channels (`Effect.fail`, `Effect.catchAll`)
3. **Always validate external data** — use Effect Schema (`Schema.decodeUnknown`) before processing upstream responses
4. **Use `SynchronizedRef`** for any mutable state that may be accessed concurrently
5. **Keep services as Effect Layers** — don't create singletons or global mutable state outside the Effect ecosystem
6. **DB writes should not crash the stream** — wrap DB operations with `Effect.catchAll` so a failed insert doesn't kill the polling loop
7. **Prefer `Effect.gen`** over pipe-based chaining for readability when sequencing multiple Effects
8. **Use `Config`** for all configurable values — never hardcode what could be environment-dependent
9. **Run Biome check before committing** — `bun run check` to auto-fix lint and formatting issues
10. **Test geospatial logic carefully** — coordinate order in Turf is `[longitude, latitude]`, not `[lat, lng]`
11. **Run tests before committing** — `bun run test` to verify no regressions
12. **Mock services via `Layer.succeed`** — never export internal functions just for testing; test through public service APIs
13. **Override Config per-test with `ConfigProvider.fromMap`** — never mutate `process.env` in tests
