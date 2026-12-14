---
description: Review .pi/ extension changes using the AST summary as structured context
argument-hint: ""
---

You are reviewing changes to `.pi/` extensions. Use the AST summary in `docs/ast-analysis/` as structured context. Do not modify code.

## Workflow

1. Read the latest AST summary under `docs/ast-analysis/`.
2. Compare it against the previous version (via git or the existing summary) to identify changed files and exports.
3. For every changed file in `.pi/extensions/`:
   - List new, removed, or modified exported symbols.
   - If the file registers tools, events, or guardrails, verify there are tests in `.pi/tests/` covering the change.
   - Check imports for anything newly pulled from dangerous modules (`node:child_process`, `node:net`, `node:http`, `node:https`, `node:dgram`, `node:tls`, `node:dns`, or equivalent network/process APIs). Flag any with a brief risk note.
4. Run `npm run typecheck` and `npm run test` before finishing.
5. Summarize your findings in plain text:
   - Files reviewed
   - Export changes
   - Tool/event/guardrail coverage status
   - Any dangerous imports flagged
   - Type-check and test results

Keep it concise. No code changes, no new files, no fluff.
