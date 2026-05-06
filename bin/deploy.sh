#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/var/www/bus-watcher"
SERVICE="bus-watcher"
HEALTH_URL="http://localhost:3100/api/v1/health"
HEALTH_RETRIES=10
HEALTH_INTERVAL=2
SYSTEMD_UNIT="/etc/systemd/system/${SERVICE}.service"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Load container config
# shellcheck source=/dev/null
source "${SRC_DIR}/container.env"

echo "Deploying bus-watcher via Podman..."

# --- Pre-flight checks ---

if ! command -v podman &>/dev/null; then
	echo "ERROR: podman is not installed."
	echo "Install it with: sudo apt-get install -y podman"
	exit 1
fi

if [ ! -d "$APP_DIR" ]; then
	echo "ERROR: App directory does not exist: $APP_DIR"
	exit 1
fi

# --- Cleanup old system-level systemd service (from non-container deploy) ---

if [ -f "$SYSTEMD_UNIT" ]; then
	echo "Removing old system-level systemd service..."
	if systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
		sudo systemctl stop "$SERVICE"
	fi
	sudo systemctl disable "$SERVICE" 2>/dev/null || true
	sudo rm "$SYSTEMD_UNIT"
	sudo systemctl daemon-reload
	echo "Old system service removed."
fi

# --- Build images ---

echo "Building runtime image ${IMAGE_NAME}:${IMAGE_TAG}..."
podman build \
	-t "${IMAGE_NAME}:${IMAGE_TAG}" \
	--target runtime \
	-f "${SRC_DIR}/Containerfile" \
	"${SRC_DIR}"

echo "Building migration image ${IMAGE_NAME}:migrate..."
podman build \
	-t "${IMAGE_NAME}:migrate" \
	--target migrate \
	-f "${SRC_DIR}/Containerfile" \
	"${SRC_DIR}"

# --- Ensure named volume exists ---

if ! podman volume exists "$DB_VOLUME" 2>/dev/null; then
	echo "Creating named volume: $DB_VOLUME..."
	podman volume create "$DB_VOLUME"
fi

# --- Run migrations (if any) ---

if [ -d "${SRC_DIR}/drizzle" ] && [ "$(ls -A "${SRC_DIR}/drizzle" 2>/dev/null)" ]; then
	echo "Running database migrations..."
	podman run --rm \
		-v "${DB_VOLUME}:/app/storage" \
		--env-file "${ENV_FILE}" \
		-e PORT=3000 \
		"${IMAGE_NAME}:migrate"
else
	echo "No migrations found, skipping."
fi

# --- Stop and remove old container ---

if podman ps -a --format '{{.Names}}' | grep -q "^${CONTAINER_NAME}$"; then
	echo "Stopping old container..."
	podman stop "$CONTAINER_NAME" 2>/dev/null || true
	podman rm "$CONTAINER_NAME" 2>/dev/null || true
fi

# --- Run new container ---

echo "Starting container ${CONTAINER_NAME}..."
podman run --detach \
	--name "$CONTAINER_NAME" \
	-p "${HOST_PORT}:${CONTAINER_PORT}" \
	--env-file "${ENV_FILE}" \
	-e "PORT=${CONTAINER_PORT}" \
	-v "${DB_VOLUME}:/app/storage" \
	--restart=always \
	"${IMAGE_NAME}:${IMAGE_TAG}"

# --- Generate systemd unit ---

echo "Generating systemd unit for container..."
podman generate systemd \
	--name "$CONTAINER_NAME" \
	--new \
	| sudo tee "$SYSTEMD_UNIT" > /dev/null

sudo systemctl daemon-reload
sudo systemctl enable --now "$SERVICE"

# --- Health check ---

echo "Waiting for health check..."
HEALTH_OK=false
for _ in $(seq 1 "$HEALTH_RETRIES"); do
	if curl -sf "$HEALTH_URL" &>/dev/null; then
		HEALTH_OK=true
		break
	fi
	sleep "$HEALTH_INTERVAL"
done

if [ "$HEALTH_OK" = true ]; then
	echo "Health check passed."
else
	echo "ERROR: Health check failed after $HEALTH_RETRIES attempts."
	echo "Rolling back to previous image..."
	sudo systemctl stop "$SERVICE" 2>/dev/null || true
	podman stop "$CONTAINER_NAME" 2>/dev/null || true
	podman rm "$CONTAINER_NAME" 2>/dev/null || true

	if podman image exists "${IMAGE_NAME}:previous" 2>/dev/null; then
		podman run --detach \
			--name "$CONTAINER_NAME" \
			-p "${HOST_PORT}:${CONTAINER_PORT}" \
			--env-file "${ENV_FILE}" \
			-e "PORT=${CONTAINER_PORT}" \
			-v "${DB_VOLUME}:/app/storage" \
			--restart=always \
			"${IMAGE_NAME}:previous"
		podman generate systemd \
			--name "$CONTAINER_NAME" \
			--new \
			| sudo tee "$SYSTEMD_UNIT" > /dev/null
		sudo systemctl daemon-reload
		sudo systemctl enable --now "$SERVICE"
		echo "Rollback complete. Check logs: podman logs $CONTAINER_NAME -f"
	fi
	exit 1
fi

# --- Tag current image as previous for rollback ---

podman tag "${IMAGE_NAME}:${IMAGE_TAG}" "${IMAGE_NAME}:previous" 2>/dev/null || true

echo ""
echo "Deploy complete."
echo "  Image: ${IMAGE_NAME}:${IMAGE_TAG}"
echo "  Port: ${HOST_PORT} -> ${CONTAINER_PORT}"
echo "  DB volume: ${DB_VOLUME}"
echo "  Rollback image: ${IMAGE_NAME}:previous"
echo "  Logs: podman logs ${CONTAINER_NAME} -f"
