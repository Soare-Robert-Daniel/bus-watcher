# --- Migration stage: full deps + drizzle-kit ---
FROM docker.io/oven/bun:1.3.13-alpine AS migrate

WORKDIR /app

COPY bun.lock package.json ./
RUN bun install --frozen-lockfile

COPY drizzle ./drizzle
COPY drizzle.config.ts ./

CMD ["bun", "run", "drizzle-kit", "migrate"]

# --- Runtime stage: production only ---
FROM docker.io/oven/bun:1.3.13-alpine AS runtime

RUN apk add --no-cache curl ca-certificates

ENV UPSTREAM_USE_CURL=true

WORKDIR /app

COPY bun.lock package.json ./
RUN bun install --frozen-lockfile --production

COPY index.ts ./
COPY src ./src
COPY drizzle ./drizzle
COPY tsconfig.json ./

RUN mkdir -p /app/storage

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD curl -sf http://localhost:3000/api/v1/health || exit 1

CMD ["bun", "run", "index.ts"]
