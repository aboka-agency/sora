#!/usr/bin/env bash
set -euo pipefail

exec code-server \
    --bind-addr 0.0.0.0:8080 \
    --auth none \
    --disable-telemetry \
    --disable-update-check \
    --user-data-dir /home/coder/.local/share/code-server \
    /workspace
