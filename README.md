# Sayuri — Pi Agent Workspace

This repository is a project-local [Pi](https://pi.dev) agent configuration built around the Sayuri engineering persona. It provides skills, extensions, prompt templates, and tests that enforce a test-driven, KISS, small-change workflow.

## What's inside

- `AGENTS.md` — Sayuri's persona and engineering philosophy (KISS, TDD, atomic git).
- `.pi/skills/` — On-demand skills for TDD/KISS/git, Node.js testing, task planning, CS/physics/math reasoning, and Kubernetes work.
- `.pi/extensions/` — Pi extensions that automate workflow guardrails:
  - `agent-state.ts` — SQLite-backed run state shared by agents and subagents.
  - `one-file-per-run.ts` — Limits edits to two distinct files per run and records deferred mutations.
  - `issue-recorder.ts` — `record_issue` tool and automatic capture of tool errors.
  - `budget-guardrails.ts` — Chunked reads, prefer-edit-over-write, test reminders, output truncation, and context compaction.
  - `storage-tool.ts` — `save_work_log` / `load_work_state` tools and usage metrics.
  - `task-orchestrator/` — Task queue and isolated subagent runner.
  - `docs-initializer.ts` — Ensures `docs/todo.md` exists at session start.
  - `done.ts` — `/done` command to run final checks and clean up.
- `.pi/lib/work-log.ts` — Shared SQLite/text work-log storage.
- `.pi/prompts/` — `/solve_issues` and `/work_plan` templates.
- `.devcontainer/` — VS Code Dev Container configuration.

## Quick start

```bash
npm install
npm run typecheck
npm test
```

## Running Pi

Inside the devcontainer, start Pi interactively:

```bash
pi
```

Project-local extensions and skills are auto-discovered from `.pi/` once the project is trusted.

## Testing

```bash
npm run typecheck
npm test

# With coverage
node --test --experimental-test-coverage .pi/lib/*.test.ts .pi/extensions/*.test.ts
```

## Notes

- This workspace does not ship a custom CLI wrapper; use the `pi` command directly.
- Issue files are tracked in `issues/`. Use `/done` or the issue-archive tooling with care to avoid deleting uncommitted history.
