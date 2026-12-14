#!/usr/bin/env bash
set -euo pipefail

# Populate the writable /workspace emptyDir with the baked-in harness and persona.
mkdir -p /workspace
if [ ! -e /workspace/.pi ]; then
    cp -r /opt/sora/.pi /workspace/.pi
fi
if [ ! -e /workspace/AGENTS.md ]; then
    cp /opt/sora/AGENTS.md /workspace/AGENTS.md
fi

exec code-server \
  --bind-addr 0.0.0.0:8080 \
  --auth none \
  --disable-telemetry \
  --disable-update-check \
  --user-data-dir /home/coder/.local/share/code-server \
  /workspace
