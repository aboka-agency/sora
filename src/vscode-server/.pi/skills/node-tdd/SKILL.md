---
name: node-tdd
description: Write rock-solid, behavior-driven tests for Node.js code using strict TDD discipline.
---

# Node.js TDD Craft

Use whenever writing, reviewing, or refactoring Node.js code with tests.

## Do NOT

These rules are hard constraints — break them and your tests rot from the inside.

```js
// ❌ Do NOT: production code without a failing test first
function getUser(id) { return db.find(id); }  // test never existed

// ✅ Correct: test drives the implementation
// 1. Write a failing test → 2. Implement → 3. Refactor
```

- Do NOT write production code before a failing test exists. Red → Green order is non-negotiable.
- Do NOT mock inside the unit under test. Mocks belong at system edges only.
- Do NOT skip boundary tests: empty strings, `null`, `undefined`, `NaN`, `Infinity`, whitespace-only, and oversized inputs.
- Do NOT snapshot timestamps, generated IDs, paths, or nondeterministic data.
- Do NOT share mutable module-level state between tests. Each test owns its data.
- Do NOT silently retry flaky tests without investigation. Fix or delete them.

## Scope Boundaries

This skill applies to: writing, reviewing, and refactoring Node.js tests under `/workspaces/Sora/src/` and `.pi/tests/`.

This skill does not apply to: Kubernetes manifest testing (use the `k8-testing` skill instead), infrastructure provisioning, or non-JavaScript code.

## When Blocked

- If the module under test does not exist or its API differs from what the task assumes, **stop** and call `record_issue`. Do not guess the API.
- If a test cannot be made deterministic (e.g., depends on real network), **stop** and report. Do not write a flaky test.
- If the test framework is not `node:test` and the project standard is `node:test`, **stop** and flag the inconsistency.

## 1. TDD Loop (Red → Green → Refactor)

- Write a **single failing test** that names the smallest behavior you are about to add or fix.
- Implement the **simplest code** that makes that test pass. No premature abstractions.
- Refactor once green, keeping the test suite passing.
- If you cannot think of a failing test, you do not yet understand the requirement.

## 2. Framework Choice

- Prefer **built-in** `node:test` + `node:assert` for Node.js ≥ 18. Zero dependency weight, native runner.
- Use **Vitest** or **Jest** only when the repo already uses them or when browser/React tooling is required.
- Stay consistent with the project's chosen framework.

## 3. Test Structure

- Format every test as **Arrange → Act → Assert**, keeping each phase visible.
- One logical concern per test. Multiple assertions are fine only when verifying one atomic outcome.
- Name tests after behavior: `returns 404 when user is not found`, not `test getUser`.

## 4. Test the Contract, Not the Implementation

- Assert observable inputs, outputs, errors, and side effects that callers depend on.
- Never assert that a private function was called or that an internal data structure has a specific shape.
- Refactoring internals should not break tests.

## 5. Boundary Coverage

Explicitly test:

- Empty strings, empty arrays, empty objects, empty maps/sets.
- `null`, `undefined`, `0`, `NaN`, `Infinity`, `-Infinity`.
- Whitespace-only strings and very long strings.
- Invalid types, malformed inputs, and out-of-range numbers.
- Async success, rejection, and timeout paths.

## 6. Mocking

- Mock at the **system edge**: HTTP clients, databases, file system, timers, `process.env`, and external services.
- Never mock inside the unit under test.
- Reset or recreate mocks in `afterEach` so state cannot leak between tests.
- Use real implementations for pure helpers; mock only what crosses a process or network boundary.

## 7. Determinism & Speed

- No real network calls, no real clocks, no unseeded randomness.
- Use `FakeTimers` when testing time-dependent logic.
- Aim for unit tests that run in milliseconds.

## 8. Error Assertions

- Assert both the error class and a meaningful message substring or code.
- Confirm the thrown/rejected error is the one you expect, not just *any* error.

## 9. Snapshots

- Acceptable only for stable, complex serialized output such as CLI help text.
- Never snapshot timestamps, generated IDs, paths, or nondeterministic data.

## 10. Fixtures & State

- Keep small fixtures inline; use factory functions for larger or reusable fixtures.
- Do not share mutable module-level state between tests.
- Each test must own its data.

## 11. Integration Tests

- Use sparingly but meaningfully for real database / API surfaces.
- Separate them into a distinct suite and tag them (`integration`, `e2e`) so CI can split fast and slow jobs.

## 12. Coverage

- Treat coverage as a guardrail, not a goal.
- Require 100% branch coverage only when the domain justifies it.
- Use coverage reports to find untested branches and edge cases.

## 13. Test Quality Gate

- Run the full test suite locally before pushing.
- Flaky tests must be fixed or deleted, never silently retried without investigation.
- Skipped tests require a comment or ticket explaining why.
