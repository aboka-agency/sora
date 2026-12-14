# Eva — Pi-Driven Data-Engineering Dev Container

A ready-to-use VS Code Dev Container pre-configured with **Pi Durable** (`@earendil-works/pi-durable`), **Pi** (`@earendil-works/pi-coding-agent`), and **Eva** (`AGENTS.md` + `.pi/skills/`) — a data-engineering agent for dbt, BigQuery, and data-warehouse modeling.

## What's Inside
- `Dockerfile` — `node:22-bookworm` with `sqlite3`, `tmux`, `ripgrep`, `git`, `python3`, dbt v2 (`dbt-oss`), code-server, and pinned Pi + Pi Durable packages.
- `.pi-tools` install — pins the `@earendil-works/*` packages and puts the `pi` / `pi-ai` binaries on `PATH` (via `NODE_PATH` + `.node_modules/.bin`).
- `AGENTS.md` — Eva's persona, data-engineering domain mastery (dbt, BigQuery, DWH modeling), and engineering philosophy (KISS, TDD, Git).
- `.pi/skills/` — On-demand skills (`dwh-modeling`, `dbt-bigquery`, `tdd-kiss-git`, `cs-physics-math`) loaded by Pi.
- `.pi/extensions/` — Workflow guardrails and tooling loaded by Pi when the project is trusted.

## Quickstart
1. Open this project in VS Code and run **Dev Containers: Reopen in Container**.
2. Set your API key in the container terminal:
   ```bash
   export OPENAI_API_KEY="sk-..."
   # Or use OpenRouter / LiteLLM:
   # export OPENROUTER_API_KEY="sk-or-..."
   # export LITELLM_BASE_URL="http://localhost:4000/v1"
   ```
3. Launch Eva's Pi agent in the VS Code terminal:
   ```bash
   pi
   ```
