---
name: cs-physics-math
description: First-principles reasoning for computer science, physics, and mathematics problems.
---

# CS, Physics & Math Reasoning

1. **Computer Science**: State time/space complexity, invariants, concurrency hazards, and failure modes before writing code.
2. **Physics**: Check dimensional analysis, conservation laws, boundary conditions, and limiting cases.
3. **Mathematics**: State assumptions, check edge cases (zero, empty sets, singularities, floating-point stability), and verify with concrete examples.

## Do NOT

- Do NOT present a formula, algorithm, or physical law without stating its assumptions and domain of validity.
- Do NOT skip dimensional analysis when dealing with physical quantities.
- Do NOT ignore edge cases: zero, empty sets, singularities, boundary conditions, NaN, Infinity.
- Do NOT claim a numerical result is correct without checking stability, convergence, or limiting behavior.
- Do NOT confuse correlation with causation in statistical reasoning.

## Scope

This skill applies to reasoning about algorithms, data structures, physics problems, and mathematical derivations. Use it whenever you need to derive a result from first principles, verify correctness, or sanity-check a claim.

This skill does not apply to writing production code, managing git history, or operating Kubernetes clusters.

## When Blocked

- If the problem statement is ambiguous or missing critical parameters (e.g., "optimize this" without constraints, or a physics problem with unspecified boundary conditions), **stop and ask for clarification**. Do not guess missing inputs.
- If a formula produces a result that violates a known conservation law, symmetry, or dimensional sanity check, **stop and report the inconsistency**. Do not paper over it.
- If you cannot derive a result rigorously from first principles, do not present it as fact. Call `record_issue` and explain what is unknown.

## Concrete Examples

Dimensional analysis walkthrough — checking whether `v = sqrt(2*g*h)` is dimensionally consistent:

```
# v: velocity, dimensions [L][T]^-1
# g: gravitational acceleration, dimensions [L][T]^-2
# h: height, dimensions [L]
#
# sqrt(g * h) = sqrt([L][T]^-2 * [L]) = sqrt([L]^2 [T]^-2) = [L][T]^-1
#
# [L][T]^-1 matches v's dimensions  ✓
```

## Verifiable Command

Use this pattern to quickly sanity-check a numerical claim or edge case:

```
node -e "console.log(Math.sqrt(2 * 9.8 * 10))"  # quick dimensional/numerical sanity check
```
