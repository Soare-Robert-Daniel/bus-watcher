# Bus GPS Endpoint & Calculation Reference

> This document describes how the bus GPS data endpoint is currently consumed and processed in the frontend, so that a backend server can replicate these calculations.

---

## 1. External API Source

The application proxies a public STB/MO-BI bus tracking API:

- **Upstream URL**: `https://maps.mo-bi.ro/api/busData`
- **Proxy path**: `/api/busData` (via Vercel rewrite in production, Vite proxy in dev)

### Vercel Rewrite (vercel.json)

```json
{
  "rewrites": [
    {
      "source": "/api/busData",
      "destination": "https://maps.mo-bi.ro/api/busData"
    }
  ]
}
```

### Vite Dev Proxy (vite.config.ts)

```ts
server: {
  proxy: {
    "/api/busData": {
      target: "https://maps.mo-bi.ro",
      changeOrigin: true,
    },
  },
}
```

---

## 2. Raw API Response Format

The upstream returns a JSON array of GTFS-Realtime-style vehicle positions. Each item has this shape:

```json
[
  {
    "id": "string",
    "vehicle": {
      "trip": {
        "routeId": "PV1_420",
        "directionId": 0,
        "startTime": "07:40:00"
      },
      "vehicle": {
        "id": "string",
        "label": "420",
        "licensePlate": "B-123-XYZ"
      },
      "position": {
        "latitude": 44.3,
        "longitude": 26.1
      },
      "timestamp": 1715000000
    }
  }
]
```

### Field Mapping (frontend → BusPosition)

| Raw field | Mapped to | Type | Notes |
|---|---|---|---|
| `id` | `id` | `string` | Entity ID |
| `vehicle.vehicle.label` | `label` | `string` | Bus route label shown on vehicle |
| `vehicle.vehicle.licensePlate` | `licensePlate` | `string` | Romanian license plate |
| `vehicle.position.latitude` | `latitude` | `number` | GPS latitude |
| `vehicle.position.longitude` | `longitude` | `number` | GPS longitude |
| `vehicle.timestamp` | `timestamp` | `number` | Unix timestamp (seconds) |
| `vehicle.trip.routeId` | `routeId` | `string` | Prefixed route ID, e.g. `PV1_420` |
| `vehicle.trip.directionId` | `directionId` | `number \| undefined` | 0=tur, 1=retur. **Often missing from API** |
| `vehicle.trip.startTime` | `startTime` | `string \| undefined` | Trip start time like `"07:40:00"` |

### Filtering

The frontend filters out entries where `vehicle.trip.routeId` is missing/falsy, then maps the rest into `BusPosition` objects.

---

## 3. Route Filtering by Bus Number

The app supports three bus routes: **418**, **420**, **438**.

When querying for a specific route, the frontend matches against multiple route ID patterns:

```ts
const routeIds = [`PV1_${routeNumber}`, routeNumber, `"${routeNumber}"`];
```

For bus 420, it matches: `["PV1_420", "420", "\"420\""]`

The full dataset is fetched once and cached, then filtered client-side per route.

---

## 4. Caching Strategy

### Global In-Memory Cache

- **TTL**: 30 seconds (matches the polling interval when direction is established)
- **Scope**: The entire bus dataset (all routes) is cached as a single blob
- **Invalidation**: TTL-based only; no manual invalidation

```ts
interface BusDataCache {
  timestamp: number;
  data: BusPosition[];
}
let globalCache: BusDataCache | null = null;
```

### Polling Intervals

| State | Interval | Rationale |
|---|---|---|
| Direction not yet established | 15 seconds | Need faster updates to detect bus movement direction |
| Direction established | 30 seconds | Normal update cadence |

### Visibility Handling

Polling pauses when the browser tab is hidden (`document.visibilityState !== "visible"`). On tab resume, an immediate fetch is triggered.

---

## 5. Route Geometry (GeoJSON)

A separate static resource provides route line geometry:

- **Upstream URL**: `https://maps.mo-bi.ro/data/layers/routes_iun2024.geojson`
- **Proxy path**: `/data/layers/routes_iun2024.geojson` (Vercel rewrite)
- **Cache-Control**: 7-day cache (set in vercel.json headers)

### Route ID Mapping

```ts
const ROUTE_IDS: Record<"418" | "420" | "438", string> = {
  "418": "PV1_418",
  "420": "PV1_420",
  "438": "PV1_438",
};
```

### Local Storage Cache

- **Key**: `"vidra-routes-data"` (obfuscated in code)
- **TTL**: 7 days
- **Optimization**: Only the features matching the 3 target route IDs are stored (not the full GeoJSON)
- **Validation**: On cache hit, checks that all 3 route IDs exist in cached features; if any are missing, invalidates and refetches

### GeoJSON Feature Shape

```json
{
  "type": "Feature",
  "properties": { "route_id": "PV1_420" },
  "geometry": {
    "type": "LineString",
    "coordinates": [[26.072, 44.255], [26.100, 44.300], ...]
  }
}
```

Each route typically has one feature per direction (tur/retur), though only the first feature's geometry is used for distance/direction calculations.

---

## 6. Core Calculations (Currently in Frontend)

These are the calculations that should be moved to the server:

### 6.1 Bus Direction Detection

**Problem**: The upstream API often omits `directionId`. The frontend computes it from GPS movement history.

**Algorithm**:

1. **Normalize the route geometry** — reverse coordinates so the line always runs in a canonical direction (south-to-north by longitude):
   ```ts
   // Reverse if first point's longitude > last point's longitude
   const shouldReverse = first[1] > last[1];
   ```

2. **Snap bus position to route line** — use `@turf/turf` `nearestPointOnLine` to find the nearest point on the route and get:
   - `location` (projected distance along the route in km)
   - `index` (nearest vertex index)

3. **Get tangent vector** at the snapped point from consecutive route coordinates.

4. **Compare movement vector vs tangent**:
   - Compute the bus's movement vector from its previous GPS position to current
   - Only process if the bus moved at least `0.02 km` (filters GPS jitter)
   - Compute the dot product of the normalized movement vector with the route tangent
   - **If dot product > 0.15** → direction is `0` (tur / outbound)
   - **If dot product < -0.15** → direction is `1` (retur / return)
   - **Otherwise** → keep the previously computed direction (or the API-provided one)

### 6.2 Remaining Distance Calculation

Once direction is known, the remaining distance to the terminus is computed:

```ts
const { canonicalCoords, totalLengthKm } = normalizeRouteDirection(rawCoords);
const snapped = turf.nearestPointOnLine(routeLine, busPoint);
const projectedKm = snapped.properties.location; // km along the route

if (directionId === 0) {
  // Tur: remaining = total - projected
  distance = totalLengthKm - projectedKm;
} else if (directionId === 1) {
  // Retur: remaining = projected
  distance = projectedKm;
}
```

### 6.3 Average Speed Calculation

Speed is derived from the projected distance history over time:

- **Window**: Last 5 minutes of data (`SPEED_HISTORY_WINDOW_MS = 300000`)
- **Minimum data**: At least 1 minute of data between oldest and newest entry
- **Formula**: `avgSpeed = |distanceDelta / timeDeltaHours|` (in km/h)

```ts
interface SpeedHistoryEntry {
  projectedKm: number;
  timestamp: number; // Unix ms
}
```

Each bus tracks a `speedHistory` array of `{projectedKm, timestamp}` entries. Entries older than 5 minutes are pruned.

### 6.4 ETA Estimation

```ts
function calculateEta(distanceKm: number | null, speedKmH: number | null): number | null {
  if (distanceKm === null || speedKmH === null || speedKmH <= 0) return null;
  return (distanceKm / speedKmH) * 60; // minutes
}
```

### 6.5 Speed Progress Indicator

Used to show the user how much speed data has been collected (since speed requires at least 1 minute of tracking):

```ts
progress = min(1, timeDeltaMs / 60000) // 0..1, reaches 1.0 at 1 minute
```

---

## 7. State Tracking Per Bus

The frontend maintains a motion state record per bus ID across polling cycles:

```ts
interface BusMotionState {
  lat: number;
  lng: number;
  projectedKm?: number;
  computedDirectionId?: number;
  speedHistory: SpeedHistoryEntry[];
}
```

This is stored in a `useRef` (persists across re-renders but not across page reloads). The server would need to maintain equivalent in-memory state per bus.

---

## 8. Complete Data Flow

```
┌─────────────────────────────────────────────────────────┐
│                     FRONTEND (current)                   │
│                                                          │
│  1. Fetch /api/busData → raw vehicle positions           │
│  2. Fetch /data/layers/routes_iun2024.geojson → geometry │
│  3. Filter buses by route ID (PV1_418/420/438)          │
│  4. For each bus:                                        │
│     a. Snap to route line (turf.nearestPointOnLine)      │
│     b. Compute direction from movement history           │
│     c. Compute projected km along route                  │
│     d. Compute remaining distance based on direction     │
│     e. Compute avg speed from projectedKm history        │
│     f. Compute ETA from distance + speed                 │
│  5. Display on map + data table                          │
└─────────────────────────────────────────────────────────┘
```

### Proposed Server Architecture

```
┌──────────────────────────────────────────┐
│              BACKEND SERVER               │
│                                           │
│  GET /api/bus/:routeNumber               │
│  ├── Poll upstream every 15-30s          │
│  ├── Maintain per-bus motion state       │
│  ├── Snap to route geometry              │
│  ├── Compute direction, distance,        │
│  │   speed, ETA                          │
│  └── Return enriched bus data            │
│                                           │
│  Response shape:                          │
│  { buses: EnrichedBusPosition[] }         │
└──────────────────────────────────────────┘
```

---

## 9. Proposed Server Response Schema

The server should return enriched bus data so the frontend no longer needs the geometry or calculation logic:

```json
{
  "buses": [
    {
      "id": "string",
      "label": "string",
      "licensePlate": "string",
      "latitude": 44.3,
      "longitude": 26.1,
      "timestamp": 1715000000,
      "routeId": "PV1_420",
      "directionId": 0,
      "directionComputed": true,
      "startTime": "07:40:00",
      "projectedKm": 5.2,
      "remainingDistanceKm": 8.3,
      "avgSpeedKmH": 22,
      "speedProgress": 1.0,
      "etaMinutes": 22.6
    }
  ],
  "fetchedAt": 1715000010000
}
```

| Field | Type | Notes |
|---|---|---|
| `directionId` | `0 \| 1 \| null` | Computed from movement if missing from upstream |
| `directionComputed` | `boolean` | Whether direction was inferred rather than from API |
| `projectedKm` | `number \| null` | Distance along the canonical route line |
| `remainingDistanceKm` | `number \| null` | Distance to terminus |
| `avgSpeedKmH` | `number \| null` | Average speed over last 5 min; null if <1 min of data |
| `speedProgress` | `number` | 0–1, fraction of 1-min minimum data collected |
| `etaMinutes` | `number \| null` | Estimated time to terminus in minutes |

---

## 10. Key Dependencies

| Dependency | Purpose | Server equivalent |
|---|---|---|
| `@turf/turf` | `nearestPointOnLine`, `lineString`, `point`, `distance`, `length` | Any GeoJSON library; TurfJS works in Node.js too |
| `suncalc` | Sunrise/sunset for solar clock | Not needed for bus endpoint server |
| `openmeteo` | Weather data | Not needed for bus endpoint server |

### Turf Operations Used

1. **`turf.lineString(coords)`** — Create a LineString from coordinates
2. **`turf.point([lng, lat])`** — Create a Point
3. **`turf.nearestPointOnLine(line, point)`** — Snap point to line; returns `{ properties: { location, index } }`
   - `location`: distance along the line in kilometers
   - `index`: index of the nearest vertex
4. **`turf.distance(point1, point2, { units: "kilometers" })`** — Haversine distance
5. **`turf.length(lineString, { units: "kilometers" })`** — Total length of a linestring

---

## 11. Constants Reference

| Constant | Value | Purpose |
|---|---|---|
| `CACHE_TTL_MS` | 30,000 (30s) | Bus data cache TTL |
| `INITIAL_INTERVAL_MS` | 15,000 (15s) | Poll interval when direction unknown |
| `SPEED_HISTORY_WINDOW_MS` | 300,000 (5 min) | Speed calculation window |
| `MIN_SPEED_DATA_MS` | 60,000 (1 min) | Minimum data duration for speed calc |
| `MIN_MOVEMENT_KM` | 0.02 | Minimum movement to process direction |
| `MIN_DIRECTION_SCORE` | 0.15 | Dot product threshold for direction |
| Route bounds | SW: [44.255, 26.072], NE: [44.371, 26.198] | Map viewport |

---

## 12. Bus Schedule Data

Static schedule data for the three routes is defined in `src/shared/utils/config.ts` as `busScheduleData`. This is **not** part of the GPS endpoint but is used alongside it for the solar clock and departure summaries. It contains:

- Per-route: `tur` and `retur` directions
- Per-direction: `station` (station name), `workingHours[]`, `weekendHours[]`
- Holiday handling via `romanianNationalHolidays` and `nonFixedHolidays` lists

This data could also be served from the server but is currently purely static/config.
