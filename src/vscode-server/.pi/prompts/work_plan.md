---
description: Create a work plan and task files using the task-planning skill
argument-hint: "<goal>"
---
/skill:task-planning

Create a complete work plan for the goal below. Focus exclusively on planning and writing files; do not start implementing code, tests, or other deliverables.

## Design awareness

1. Before planning, check whether `docs/SYSTEM_DESIGN.md` exists.
2. If it exists, read it and treat it as the source of truth for the system's architecture, constraints, and acceptance criteria.
3. If a design doc exists, the first task must be to write failing tests that encode the acceptance criteria from `docs/SYSTEM_DESIGN.md`. Specifically, T01 must be: **Write failing tests that encode the acceptance criteria from `docs/SYSTEM_DESIGN.md`**. Implementation tasks may only begin after those tests exist.
4. If no design doc exists, proceed with the standard planning workflow below, but note in the plan that the first task should be to clarify requirements (for example, by running `/design`) before code is written.

## Planning workflow

1. Write the high-level plan to `work/work_plan.md` (relative to the current project root). Include the goal, success criteria, ordered steps, dependencies, and rough time estimates.
2. Break each step into a concrete, small task and write it to `work/tasks/T01.md`, `work/tasks/T02.md`, etc.
3. Ensure each task is small enough to finish in one sitting and has a clear "done" definition.

Goal: ${@}
