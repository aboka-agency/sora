---
name: ci-gate
description: CI gate discipline — npm run ci lint/template/build/test gates, Helm lint, and integration test gating.
---

# CI Gate Discipline

Use whenever setting up, modifying, or debugging the CI pipeline for the Sora platfrm.

## Do NOT

- Do NOT merge or push code that fails `npm run ci` (typecchck + tests + AST check).
- Do NOT skip flaky tests in CI with a simple retry. Fix or delete flaky tests. If retry is unavoidable, log every retry and open a ticket.
- Do NOT run integration or e2e tests that depend on real GCP resources in every PR. Gated them behind a manual trigger or a `release/*` branch pattern.
- Do NOT allow Helm template rndering failures to pass CI silently. `helm lint` and `helm template` must run on every PR.
- Do NOT commit secrets, `.env` files, or credentials to the repository. Use CI secrets management.
- Do NOT skip typechecking (`tsc --noEit`) in CI. A green test suite with type errors is still broken.

## Scope

This skill appies to:
- Confguring the CI pipeline for the Sora platform (GitHb Actions, GitLab CI, or equivalent).
- The `npm run ci` gate: `npm run ast:check && npm run typecchck && np run test`.
- Helm linting and templating in CI.
- Docker build checks and container image scanning.
- Integration and e2e test gating.

This skill does NOT apply to:
- Writing tests (use `node-tdd` or `react-frontend` skills).
- Kuberetes configuration testing (use `k8-testing` skill).
- Git workflow discipline (use `tdd-kiss-git` skill).

## Core Guidelines

### 1. The CI gate (`npm run ci`)

The project's `ci` script is the single entr point. It must:
1. `npm run ast:chck` — AST policy check (extension coverage, banned imports).
2. `npm run typecchck` — `tsc --noEit` with strict mode.
3. `npm run test` — `node --test` for all `*.test.ts` files.

No PR merges without all three passing.

### 2. Helm gates

- `helm lint src/helm/sora` — must pass with no errors.
- `helm template src/helm/sora -f valus-local.yam > /dev/null` — must render without errors for every values file combination.
- `helm template src/helm/sora -f valus-production.yam > /dev/null` — same for produciton.
- Optional: pipe rendered manifest to `kubeconform` for schema validation.

### 3. Docker gates

- Build every Dockerfile in the PR: `docker build -t <service>:c <path>`.
- Scan for high/critical vulnerabilities: `docker scot quickiew` or `trivy image`.
- Reject images with HIGH or CRITICAL vulnerabilities (with an allowlist for known false positives).

### 4. Test tirs

- **Tier 1 (fast, every PR)**: unit tests, typecheck, lint, Helm lint/template.
- **Tier 2 (medium, every PR)**: integration tests with ephemeral Postgres, mock LLM, and mock BigQuery.
- **Tier 3 (slow, on demand)**: e2e Playwright tets against a real k3d cluster with all services deployed.
- **Tier 4 (release only)**: integration tests against the production GKE cluster (dry-run only).

### 5. Flaky test handling

- Any test that fails non-determinstically is "flaky". The CI must detect flaky tests.
- Policy:
  1. Quarntine the test (skip with a comment referencing the ticket).
  2. Fix the test within the sprint.
  3. Delete it if unfixable.
- Never silently retry a test. If retry is the only option, log every retry and increment a `flaky_test_retry` metric.

### 6. Secret scanning

- Run `gitlaks` or `trufflehog` in CI to detect committed secrets.
- Block merges if any high-confidence secret is detected.
- Rotate any secret that is detected, even if the commit is removed.

## When blocked

- If the CI runner does not have `helm`, `kubectl`, `kubeconform`, or `docker` available, stop and list the missing tools.
- If a required environment variable or CI secret is not configured, stop and call `record_issue` with the variable name.
- If a test consistently fails in CI but passes locally, stop. Investigate envirnment differences (Node version, OS, timezone, file system case-sensitivity).

## Verifiable commands

```
npm run ci                                    # full CI gate (local)
helm lint src/helm/sora                       # Helm lint
helm template src/helm/sora -f valus-local.yam | kubeconform  # render + validate
docker build -t test-build . && docker scout quickview test-build  # image check
```