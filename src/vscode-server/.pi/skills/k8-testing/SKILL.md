---
name: k8-testing
description: Validate, render, lint, and behavior-test Kubernetes configuration before it reaches a cluster.
---

# Kubernetes Configuration Testing

Use whenever producing, reviewing, or refactoring Kubernetes manifests, Helm charts, or Kustomize overlays.

## Do NOT

- Do NOT commit real tokens, certificates, or kubeconfigs — even in test fixtures. Use placeholders.
- Do NOT dry-run against production clusters. Use ephemeral or non-production namespaces.
- Do NOT use `:latest` tags, floating semver ranges, or unpinned digests in production manifests.
- Do NOT ignore medium-severity security findings silently. Track them in an allowlist or backlog.
- Do NOT skip template rendering for any overlay or values-file combination that teams actually deploy.

## Scope

This skill applies to: validating, linting, and behavior-testing Kubernetes manifests, Helm charts, and Kustomize overlays before they reach a cluster.

This skill does not apply to: application-level unit tests, Node.js code quality, or cloud-provider-specific CLI tools.

## When Blocked

- If `kubeconform`, `helm`, or `kustomize` is not installed in the environment, stop and call `record_issue`. Do not skip validation.
- If a CRD schema is missing and `kubeconform` cannot validate CRs, stop and report the gap.
- If a security scanner flags a finding you do not understand, stop and report. Do not silently suppress it.

Example — reporting a missing tool:

```bash
$ kubeconform --version
bash: kubeconform: command not found
# → stop and run: record_issue "kubeconform not installed — cannot validate manifests"
```

## 1. YAML Validation

- Run `kubeconform` against the target Kubernetes API version for every manifest.
- Include CRDs with `-schema-location` or a local CRD schema directory.
- Fail fast on malformed YAML before any further checks.

## 2. Deterministic Rendering

- **Kustomize**: run `kustomize build <overlay>` for every overlay.
- **Helm**: run `helm template <chart> --values <values-file>` for every values file and feature combination.
- Pin `kubectl`, `kustomize`, and `helm` versions in CI to avoid rendering drift.

## 3. Overlay / Values Coverage

- Every environment overlay (`dev`, `staging`, `prod`) must render successfully.
- Every optional feature flag or conditional branch in Helm must produce valid manifests.
- Add a test case for each combination that a team actually deploys.

## 4. Policy & Structural Correctness

- Use `conftest` with Rego policies or `kyverno-cli` for project-specific rules.
- Enforce at minimum:
  - Resource requests and limits.
  - Liveness and readiness probes.
  - Non-root container execution.
  - Read-only root filesystem.
  - Explicit image tags, no `latest`.
  - Non-empty `securityContext`.

## 5. Security Linting

- Run `checkov`, `trivy config`, or `kubescape` against rendered manifests.
- Fail the build on high/critical findings.
- Track medium findings in an allowlist or backlog; do not ignore them silently.

## 6. Server-Side Dry-Run

- Run `kubectl apply --dry-run=server` in a non-production namespace when a cluster is available.
- Use a short-lived, scoped kubeconfig with minimal permissions.
- Never dry-run against production.

## 7. Runtime Behavior Tests

- Use `helm test` post-install hooks or an ephemeral `kind`/`k3d` job to verify the deployed workload responds correctly.
- For controllers/operators, assert reconciliation outcomes, not just manifest existence.
- Gate these tests in CI; destroy the cluster immediately after.

## 8. Secrets Hygiene

- Never commit real tokens, certificates, or kubeconfigs.
- Use placeholder values in test fixtures.
- Rotate any credential that accidentally touches CI.

## 9. Version Pinning

- Verify that container image tags, Helm chart versions, and base images are explicit.
- Reject `latest`, floating semver ranges, or unpinned digests in production manifests.

## 10. Readable Failures

- Output the rendered manifest and the exact failing policy/rule on failure.
- Use `yq` to extract and print the specific fields that caused the failure.
- Keep error messages actionable.

## 11. Test Quality Gate

- Run the full config test suite locally or in CI on every PR.
- Treat template rendering failures as build failures.
- Document the *why* of any non-obvious policy in a comment or ADR.
