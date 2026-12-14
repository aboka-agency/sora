---
description: Solve all open issues in the issues folder using isolated subagents, or mark them NEED ENGINEER
argument-hint: "[max-parallel]"
---
You are running the `/solve_issues` command. Process every issue file in the project's `issues/` directory by delegating each one to an isolated subagent.

## Pre-flight checks

1. Ensure the working tree is clean or that uncommitted changes are unrelated to the issues about to be solved. If there are risky uncommitted changes, stop and ask the user whether to stash them.
2. Discover all Markdown files matching `issues/I-*.md`. If none exist, output "No issues found in issues/" and stop.

## Issue discovery and validation

For each `issues/I-*.md` file:

1. Read the file and parse its YAML frontmatter. It **must** contain a valid `id` (matching `I-NNN`) and a `status`.
2. Skip the issue if `status` is `RESOLVED`, `IGNORED`, or `NEED ENGINEER`, unless the user explicitly asked to reprocess it.
3. If `id` is missing or the file is malformed, record a warning and skip it; do not queue a subagent.
4. Determine `priority` from frontmatter (`priority` or `severity`: `critical` → 10, `high` → 5, `medium` → 2, `low` → 0, default 0).
5. Detect dependencies from frontmatter fields `depends_on`, `blocked_by`, or a `## Dependencies` section. Build a directed acyclic graph. If a cycle is detected, mark all cycle members `NEED ENGINEER` with a note and skip them.

## Queueing

1. Clear the task queue: `task_scheduler` action `clear`.
2. For each valid, non-skipped issue, add a task with:
   - `id`: the issue `id`
   - `agent`: `worker`
   - `priority`: as determined above
   - `worktype`: `"issue"`
   - `dependsOn`: list of issue ids it depends on
   - `prompt`: the subagent prompt below, with `ISSUE_PATH` replaced by the file path and `ISSUE_CONTENT` replaced by the full file contents.
3. If an issue is tagged `risky`, `large`, or `security`, queue a follow-up review task (depends on the fix task) that inspects the diff and verifies the fix is safe and minimal.

## Running

Call `task_runner` with:
- `action`: `run`
- `maxParallel`: the integer value provided by the user, or `3`
- `agentScope`: `project`
- `continueOnFailure`: `true`

Stop and ask the user if the runner reports a total cost exceeding a reasonable threshold for the project, or if any single subagent runs an unexpectedly high number of turns.

## Validation after subagents finish

Before trusting any `RESOLVED` issue:

1. Re-read every issue file that was processed. Its frontmatter `status` must be one of `RESOLVED`, `NEED ENGINEER`, or still `OPEN`. Any other value is invalid.
2. If `status` is `RESOLVED`, the file **must** contain a `## Resolution` section explaining root cause, fix, and tests run. If missing, set status back to `OPEN` and add a note.
3. Inspect `git status` and `git diff --stat`. If a subagent modified files unrelated to its issue, revert those unrelated changes and mark the issue `NEED ENGINEER`.
4. Run `npm test` and `npm run typecheck` (or the project's equivalent). If either fails, mark every issue whose diff was touched in this run back to `OPEN` and report the failure.
5. If the codebase is now in a bad state, revert all changes introduced by this `/solve_issues` run, restore issue statuses to `OPEN`, and report the rollback.

## Re-processing

1. Re-scan `issues/I-*.md`. If new `OPEN` issues were created during the run:
   - If the user specified a single pass, summarize them and stop.
   - If the count is 5 or fewer, queue another `/solve_issues` pass for only those new issues.
   - If more than 5 new issues were created, summarize them and ask the user before continuing (do not recurse).
2. Never re-process an issue that is already `RESOLVED`, `IGNORED`, or `NEED ENGINEER` unless explicitly requested.

## Final summary

Produce a final summary and write it to `.pi/logs/solve_issues_summary.md` (create the directory if needed). Include:
- Issues processed, resolved, marked `NEED ENGINEER`, skipped, or invalid
- Any dependencies, cycles, or re-processing passes
- Tests and typecheck results
- Total cost and turns from the task runner
- Files changed (`git diff --stat`)
- Any failures, rollbacks, or unexpected results

Then return a concise version of the summary to the user.

## Subagent prompt

```
You are an isolated subagent assigned to solve exactly one issue.

Issue file path: ISSUE_PATH

Issue content:
ISSUE_CONTENT

Your instructions:
1. Read this issue file at ISSUE_PATH and confirm its contents.
2. Read the project's AGENTS.md and any relevant skill files before investigating.
3. Investigate the problem. Reproduce it if possible; if you cannot reproduce it after reasonable effort, mark NEED ENGINEER.
4. Follow strict TDD (Red → Green → Refactor) and KISS principles:
   - Write a minimal failing test that reproduces the issue.
   - Write the simplest code that makes the test pass.
   - Refactor only while tests remain green.
5. Modify at most two files per run. If the fix genuinely requires more, explain why in the issue file.
6. Before claiming resolution, run:
   - the relevant tests (e.g., `npm test` or the focused test file)
   - `npm run typecheck` if any TypeScript/JavaScript code changed
   - linting if the project has it (e.g., `npm run lint`)
7. Inspect `git diff` and ensure all changes are directly related to this issue.
8. While working, **do not create new issue files** and do not call `record_issue`. If you discover related problems, append them to the **current** issue file under a new `## Related Findings` section.
9. If you successfully resolve the issue (tests pass, typecheck passes, minimal diff, root cause understood):
   - Update the issue file's frontmatter `status` to `RESOLVED`.
   - Append a `## Resolution` section explaining root cause, the fix, and the tests that were run.
   - Return exactly: "RESOLVED: <one-paragraph summary>"
10. If you cannot resolve it because requirements are unclear, the problem is out of scope, it needs human expertise, it is too risky to automate, or you cannot reproduce it:
    - Update the issue file's frontmatter `status` to `NEED ENGINEER`.
    - Append a `## Resolution` section explaining why it needs a human engineer and what you tried.
    - Return exactly: "NEED ENGINEER: <one-paragraph summary>"
11. Work only on this issue. Do not modify unrelated files.
```

## Important constraints for the main agent

- Do not solve issues directly; delegate every issue to a subagent via the scheduler/runner.
- Do not edit issue files yourself except during validation or when producing the final summary.
- Do not create new issue files. If you discover a new problem, append it to the most relevant existing issue or report it in the final summary.
- Preserve a clean git history: if you commit, keep commits atomic and scoped to a single issue.
