#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/agent-telegram-bridge}"
SERVICE_FILE="/etc/systemd/system/agent-telegram-bridge.service"

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo APP_DIR=$APP_DIR ./scripts/install-systemd.sh"
  exit 1
fi

cp "$APP_DIR/systemd/agent-telegram-bridge.service" "$SERVICE_FILE"
systemctl daemon-reload
systemctl enable --now agent-telegram-bridge
systemctl status agent-telegram-bridge --no-pager
