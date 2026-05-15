#!/usr/bin/env bash
set -euo pipefail
prompt="$(cat)"
exec claude --print --output-format text "$prompt"
