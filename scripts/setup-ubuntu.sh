#!/usr/bin/env bash
set -euo pipefail

sudo apt update
sudo apt install -y git curl nodejs npm
node -v
npm -v

echo "Now install Claude Code or Codex, edit .env and config/projects.local.yml, then run npm install && npm run build && npm start."
