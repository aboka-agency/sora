#!/usr/bin/env bash
set -euo pipefail

AGENT_DIR="/home/coder/.pi/agent"

# /workspace is a PersistentVolumeClaim (survives pod restarts). The harness and
# persona are image-owned, so always refresh them rather than leave stale copies.
# User data (e.g. /workspace/data-project) is left untouched.
mkdir -p /workspace
rm -rf /workspace/.pi
cp -r /opt/sora/.pi /workspace/.pi
cp -f /opt/sora/AGENTS.md /workspace/AGENTS.md

# User-level agent directory so `pi` (Eva + skills) works from ANY cwd,
# not just /workspace.
mkdir -p "$AGENT_DIR"
cp -f /opt/sora/AGENTS.md "$AGENT_DIR/AGENTS.md"
for dir in skills prompts agents; do
    rm -rf "$AGENT_DIR/$dir"
    cp -r "/opt/sora/.pi/$dir" "$AGENT_DIR/$dir"
done

exec code-server \
  --bind-addr 0.0.0.0:8080 \
  --auth none \
  --disable-telemetry \
  --disable-update-check \
  --user-data-dir /home/coder/.local/share/code-server \
  /workspace