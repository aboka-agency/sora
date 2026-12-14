---
name: task-planning
description: Break big development tasks into tiny, focused steps for humans and pi subagents.
---

# Planning Development Tasks

Use this whenever you need to turn a big, scary coding job into small, doable steps — especially when those steps will be run by subagents.

Think of a project like building with LEGO: you do not dump every brick on the floor. You follow the booklet, one step at a time.

## Do NOT

- Do NOT create a task without a clear, single-file or single-behavior scope. "Refactor the auth module" is not a task.
- Do NOT write a task without acceptance criteria that include an exact command to run and expected result.
- Do NOT assign a subagent more than two files to modify in one task.
- Do NOT omit the "When blocked" section from any task file.
- Do NOT chain more than three levels of `dependsOn`. Flatten when possible.
- Do NOT guess file paths, API signatures, or module names when writing tasks. Read the code first.

See section 7 below for blocker-handling rules. If a task requires modifying more than two files and cannot be split further without breaking dependencies, stop and call `record_issue`. Do not squeeze a three-file change into a single task.

## Scope boundaries

This skill applies to:
- Planning development work and splitting large tasks into subagent-sized units.
- Writing `work/tasks/TNN.md` files with clear contracts.

This skill does NOT apply to:
- Writing production code.
- Authoring tests.
- Configuring Kubernetes.
- Reviewing PRs.

## Where We Keep Plans

- The big picture goes in `work/work_plan.md` (relative to project root).
- Each task gets its own file in `work/tasks/` named `T01.md`, `T02.md`, etc.
- When a task is done, mark it done inside the file.

Example:

```
work/work_plan.md
work/tasks/T01.md
work/tasks/T02.md
```

## Planning for Humans

1. Understand the goal in one simple sentence.
2. Chop the work into the smallest pieces that can be finished in one sitting.
3. Order them by dependency (walls before roof).
4. For each piece, list what you know and what you need to learn.
5. Guess how long each piece takes; break fuzzy ones smaller.
6. Pick the first piece, finish it, then pick the next.
7. Check that nothing broke after each piece.
8. Update the plan when things change.

## Planning for Pi Subagents

Subagents are fast but literal. A vague task makes them rewrite files you did not ask for, invent APIs, or skip tests. A good subagent task is a **contract**: one file, one behavior, one verifiable outcome.

### 1. One task = one file or one observable behavior

A subagent should change **one file** or implement **one behavior**. If the work touches two files, split it into two dependent tasks.

Good scopes:

- Fix null-deref in `src/parser.js::parseHeader()`.
- Add a test for empty input in `tests/tokenize.test.js`.
- Rename `oldName` to `newName` in `config/schema.yaml`.

Bad scopes:

- Refactor the whole auth module.
- Fix all lint errors.
- "Make it work."

### 2. Use the standard task contract

Every `work/tasks/TNN.md` loaded by `task_scheduler` should follow this shape:

```markdown
---
agent: worker
id: TNN
dependsOn: []
---

## Goal
One-sentence description of the single behavior or file change.

## Files to change
- `path/to/file.ext`

## Files to read (context only)
- `path/to/test.ext`
- `path/to/other.ext`

## Invariants / constraints
- Do not change function `foo()`.
- Do not edit files outside the list above.
- Keep existing behavior for non-empty inputs.

## Acceptance criteria
1. Run `<test command>` and confirm it passes.
2. Verify `<specific behavior>` is observed.
3. Only the allowed files are modified.

## When blocked
If `<assumption>` is false, stop and record an issue with `record_issue`. Do not invent APIs or file paths.
```

### 3. Keep tasks tiny

- One logical change per task.
- Estimated effort: one agent run.
- Diff size: roughly 5–40 lines.
- If you cannot write the acceptance criteria in two bullets, split the task.

### 4. Always define "done" with a command

Include the exact command the subagent should run and the expected result:

```
Run:  node --test tests/calc.test.js
Expected: all tests pass.
```

If no test exists yet, the first task is often **write the failing test** (Red phase of TDD).

### 5. Forbid out-of-scope edits

Add this constraint to every task:

> Do not edit any file outside the list above. If another file needs to change, stop and record an issue.

This enforces the rule: modify at most two files per agent run, and only the ones assigned.

### 6. Chain dependencies correctly

Use `dependsOn` so a subagent never works on a file another subagent is changing:

- `T01.md` — extract helper in `src/util.js`
- `T02.md` — use helper in `src/parser.js` (`dependsOn: [T01]`)

### 7. Include blocker handling

Every task should end with a "When blocked" section. If reality differs from the task description, the subagent must stop and call `record_issue` instead of guessing.

### 8. Good task example

```markdown
---
agent: worker
id: T03
dependsOn: [T02]
---

## Goal
Add input validation to `src/calc.js::divide(a, b)` so it throws `RangeError` when `b === 0`.

## Files to change
- `src/calc.js`

## Files to read (context only)
- `tests/calc.test.js`

## Invariants / constraints
- Do not change the return value when `b !== 0`.
- Do not modify any function other than `divide`.
- Do not change `tests/calc.test.js` in this task.

## Acceptance criteria
1. `node -e "require('./src/calc').divide(4, 0)"` throws `RangeError`.
2. `node --test tests/calc.test.js` still passes.
3. Only `src/calc.js` is modified.

## When blocked
If `divide` does not exist or the file layout differs, record an issue with `record_issue` and finish.
```

### 9. Bad task example

```markdown
---
agent: worker
id: T03
dependsOn: []
---

Fix the math bugs and make tests pass.
```

Why it is bad: no file list, no specific bug, no acceptance command, no invariants. The subagent will guess and probably break things.

## Remember

A good plan is not perfect. A good plan is clear, small, and verifiable — so the next step can be taken without panic or hallucination.
