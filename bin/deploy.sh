#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/var/www/bus-watcher"
SERVICE="bus-watcher"
HEALTH_URL="http://localhost:3100/api/v1/health"
HEALTH_RETRIES=10
HEALTH_INTERVAL=2
QUADLET_DIR="/etc/containers/systemd"
QUADLET_FILE="${QUADLET_DIR}/${SERVICE}.container"
LEGACY_UNIT="/etc/systemd/system/${SERVICE}.service"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Load container config
# shellcheck source=/dev/null
source "${SRC_DIR}/container.env"

echo "Deploying bus-watcher via Podman Quadlet..."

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

# --- Cleanup legacy podman-generate-systemd unit (if present) ---

if [ -f "$LEGACY_UNIT" ]; then
	echo "Removing legacy systemd unit from podman generate systemd..."
	if systemctl is-active --quiet "$SERVICE" 2>/dev/null; then
		sudo systemctl stop "$SERVICE"
	fi
	sudo systemctl disable "$SERVICE" 2>/dev/null || true
	sudo rm "$LEGACY_UNIT"
	sudo systemctl daemon-reload
	echo "Legacy unit removed."
fi

# Also remove any leftover manually-managed container
if podman ps -a --format '{{.Names}}' | grep -q "^${CONTAINER_NAME}$"; then
	echo "Removing old manually-managed container..."
	podman stop "$CONTAINER_NAME" 2>/dev/null || true
	podman rm "$CONTAINER_NAME" 2>/dev/null || true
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

# --- Write Quadlet unit file ---

echo "Writing Quadlet unit file..."

sudo mkdir -p "$QUADLET_DIR"

# Resolve ENV_FILE to absolute path for the container file
REAL_ENV_FILE="$(readlink -f "$ENV_FILE")"

sudo tee "$QUADLET_FILE" > /dev/null <<EOF
[Unit]
Description=Bus Watcher - Real-time bus GPS tracking service
After=network-online.target
Wants=network-online.target

[Container]
Image=localhost/${IMAGE_NAME}:${IMAGE_TAG}
ContainerName=${CONTAINER_NAME}
PublishPort=${HOST_PORT}:${CONTAINER_PORT}
EnvironmentFile=${REAL_ENV_FILE}
Environment=PORT=${CONTAINER_PORT}
Volume=${DB_VOLUME}:/app/storage

[Service]
Restart=always
RestartSec=5
ExecStartPre=/usr/bin/podman image exists localhost/${IMAGE_NAME}:${IMAGE_TAG}

[Install]
WantedBy=multi-user.target
EOF

# --- Reload systemd and generate persistent service unit ---

echo "Reloading systemd (Quadlet will generate the service unit)..."
sudo systemctl daemon-reload

# Quadlet generates units in /run/systemd/generator/ which can't be enabled.
# Copy the generated unit to /etc/systemd/system/ so it persists and can be enabled.
GENERATED_UNIT="/run/systemd/generator/${SERVICE}.service"
if [ -f "$GENERATED_UNIT" ]; then
	sudo cp "$GENERATED_UNIT" "/etc/systemd/system/${SERVICE}.service"
	sudo systemctl daemon-reload
fi

echo "Starting ${SERVICE} service..."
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

	if podman image exists "localhost/${IMAGE_NAME}:previous" 2>/dev/null; then
		sudo sed -i "s|Image=.*|Image=localhost/${IMAGE_NAME}:previous|" "$QUADLET_FILE"
		sudo systemctl daemon-reload
		sudo systemctl enable --now "$SERVICE"
		echo "Rollback complete. Check logs: journalctl -u ${SERVICE} -f"
	fi
	exit 1
fi

# --- Tag current image as previous for rollback ---

podman tag "localhost/${IMAGE_NAME}:${IMAGE_TAG}" "localhost/${IMAGE_NAME}:previous" 2>/dev/null || true

echo ""
echo "Deploy complete."
echo "  Image: ${IMAGE_NAME}:${IMAGE_TAG}"
echo "  Port: ${HOST_PORT} -> ${CONTAINER_PORT}"
echo "  DB volume: ${DB_VOLUME}"
echo "  Quadlet: ${QUADLET_FILE}"
echo "  Rollback image: ${IMAGE_NAME}:previous"
echo "  Logs: journalctl -u ${SERVICE} -f"
