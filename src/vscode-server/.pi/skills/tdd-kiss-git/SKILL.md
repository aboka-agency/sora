---
name: tdd-kiss-git
description: Eva's core engineering workflow — KISS simplicity, Red-Green-Refactor TDD, and atomic Git hygiene.
---

# TDD, KISS & Git Workflow

1. **KISS First**: Choose the simplest design that satisfies the requirement. Reject premature abstractions and unnecessary dependencies.
2. **Red → Green → Refactor**:
   - Write a failing test first that captures the requirement or bug.
   - Implement the minimal code to make the test pass.
   - Refactor for clarity while keeping all tests green.
3. **Git Hygiene**:
   - Stage cohesive, atomic changes.
   - Write imperative commit messages explaining *why*, not just *what*.
   - Use `git bisect` for regressions and `git rebase -i` for clean local history before pushing.

## Do NOT

- Do NOT skip writing tests before implementation.
- Do NOT commit secrets, build artifacts, or unrelated formatting changes.
- Do NOT force-push to shared branches (`main`/`master`).
- Do NOT over-engineer — a 10-line function beats 5 classes and an event bus.
- Do NOT guess at requirements; if unclear, stop and ask.

## Scope

This skill applies to: writing code, writing tests (including `dbt test` for data models), staging commits, and preparing pull requests.

This skill does NOT apply to: infrastructure provisioning, Kubernetes manifest authoring, or data modelling (use the `dwh-modeling` skill).

## When Blocked

- If a test cannot be written because the requirement is ambiguous, stop and call `record_issue`. Do not invent requirements.
- If `git rebase -i` encounters a conflict you cannot resolve, stop and report. Do not force-resolve.
- If you are about to commit and `git diff` shows unrelated changes, abort the commit and report.

## Examples

### Red → Green → Refactor

```bash
# Red: write a failing test first
node --test tests/foo.test.js     # FAIL
dbt test --select stg_customers   # FAIL (dbt data test)

# Green: write minimal code to pass
node --test tests/foo.test.js     # PASS
dbt test --select stg_customers   # PASS

# Refactor: clean up while staying green
node --test tests/foo.test.js     # still PASS
dbt test                          # still PASS
```

### Good vs Bad Commit Messages

```text
# Good
fix: handle null platform in dim_orders

The `dim_orders` model reconciled `orders.platform` via a LEFT JOIN and
left NULL where the platform was unmapped, producing an untracked "other"
bucket. Replaced the join with COALESCE to a default 'unknown'.

# Bad
fixed stuff
```

## Verifiable Command

Run this before committing to verify only intended files are staged:

```bash
git diff --cached --name-only   # verify only intended files are staged
```

Run the tests before pushing:

```bash
node --test tests/foo.test.js   # application unit tests
dbt test                        # data model tests
```
