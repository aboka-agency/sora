---
name: k8-helm
description: Kubernetes and Helm — Deployments, Services, StatefulSets, Jobs, Ingress, NetworkPolicy, Helm chart design, and values files.
---

# Kubernetes & Helm

Use whenever writing, reviewing, or deploying Kubernetes manifests and Helm charts for the Sora platform.

## Do NOT

- Do NOT write raw Kuberetes YAML when a Helm chart exists. Use `helm template` or modify the chart.
- Do NOT use `:latest` tags, floating semver ranges, or unpinned digests in production manifests.
- Do NOT create Services or Ingresses that expose a pod directly to the internet without TLS termination.
- Do NOT deploy a StatefulSet without a PersistentVolumeClaim template and a backup strategy.
- Do NOT skip resource requests and limits on every container. Spot instances depend on accurate scheduling.
- Do NOT hard-code environment-specific values (hostnames, IPs, secrets) in chart templates. Use values files.

## Scope

This skill applies to:
- Designing Kubernetes resources for the Sora platform: Deployments, Services, StatefulSets, Jobs, CronJobs, Ingress, NetworkPolicy.
- Helm chart design in `/workspaces/Sora/src/helm/sora`.
- Values files for local (`values-local.yaml`) and production (`values-production.yaml`).
- Init containers for database migrations and repository clonng.

This skill does NOT apply to:
- Spot-instance-specific tuning (use `k8-spot-tolerant` skill).
- Kubernetes confguration testing and lintng (use `k8-testing` skill).
- Local cluster creation with k3d/kind (use `k8-local-dev` skill).
- GCP/GKE cluster management (use `gcp-gke` skill).

## Core Guielines

### 1. Helm chart structure

```
src/helm/sora/
├── Chart.yaml
├── values.yaml
├── values-local.yaml
├── values-production.yaml
├── templates/
│   ├── _helpers.tpl
│   ├── ingress.yaml
│   ├── network-policy.yaml
│   ├── postges/
│   │   ├── statefulset.yaml
│   │   ├── service.yaml
│   │   └── pvc.yaml
│   ├── core-backend/
│   │   ├── deployee.yaml
│   │   └── service.yaml
│   ├── dbt-runner/
│   │   └── job.yaml
│   └── ...
└── crds/
    └── ...
```

### 2. Resource types

- **Deployment** for stateless services: Core Backend, AI Gateay, Platform UI, Assistant Chatbot.
- **StatefulSet** only for Postgres. Do not use StatefulSet for stateless workloads.
- **Job** for dbt Runner execution, database migrations, repository cloning.
- **CronJob** for scheduled backps, dbt manifest refresh, usage stats aggregation.
- **Ingress** for external traffic routing. Use a single Ingress with path-based routing.
- **NetworkPolicy** to restrict pod-to-pod and pod-to-external traffic.
- **Service** cluster-internal, type `ClusterIP`. Never use `NodePort` or `LoadBalancer` (the ingress handles external traffic).

### 3. Ingress and routing

- Single Ingress resource routes by host and path:
  - `/` → Platform UI (static assets)
  - `/api/` → Core Backend
  - `/coder/` → VS Code Server
  - `/chat/` → Assistant Chatbot (WebSocket support)
- Secrets for TLS: `tls-cert-secret` referencing the cert-manager certificate.
- Source-range allowlisting for VPN-only access: `nginx.ingress.kuberetes.io/whitelist-source-range`.

### 4. Init containers

- Migration init container: runs `npx node-pg-migrate up` before the Core Backend starts.
- Repo clone init container: clones the private GitHub data repository for the VS Code Server.
- Init containers must have the same security context as the main container (non-root, read-only root filesystem where possible).

### 5. ConfigMaps and Secrets

- Use Kuberetes Secrets (not ConfigMaps) for: database passwords, API keys, OAuth secrets, TLS private keys.
- Use ConfigMaps for: dbt profiles, application config, feature flags.
- Mount Secrets as volumes, not as environment variables (prevents accidental `env` logging).
- Reference Secrets by name in Helm values; never include secret data in values files.

### 6. Probes

- Every Deployment and StatefulSet must define:
  - `startupProbe`: slow to fail (allows init time).
  - `readinessProbe`: fast, checks if the pod can serve traffic.
  - `livenessProbe`: conservative, only fails on unrecoverable state (deadlock, out of memory).

## When blocked

- If a required CRD is not installed in the cluster, stop and call `record_issue` with the CRD name and version.
- If `helm lint` or `helm template` produces errors, stop and report the exact error. Do not skip linting.
- If the target Kuberetes version is below the minimum supported by the chart's API versions, stop and report the version gap.

## Veriable commands

```
helm lint src/helm/sora                        # lint chart
helm template src/helm/sora -f values-local.yaml | kubeconform  # render + validate
kubectl apply --dry-run=server -f <manifst>    # server-side dry run
```