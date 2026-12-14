---
name: gcp-gke
description: GCP / GKE production deployment — cluster creation, node pools (spot and standard), europe-central2 pinning, Workload Identity, and secrets management.
---

# GCP / GKE Production Deployment

Use whenever configuring or managing the production Google Kuberetes Engine cluster for the Sora platform.

## Do NOT

- Do NOT create GKE clusters outside `europe-central2` (Warsaw region). This is a hard regulatory requirement.
- Do NOT run Postgres or other stateful workloads on spot node pools. Spot is for stateless compute only.
- Do NOT hard-code project IDs, service account emails, or resource names in application code. Use Kuberetes Secrets and values files.
- Do NOT expose the Kuberetes API server to the public internet. Use `--enable-master-authorized-networks` with the VPN CIDR.
- Do NOT use the default GKE service account for workloads. Create dedicated service accounts with least-privlege permissions per workload.
- Do NOT create resources manually in the GCP console. All resources are defined in the Helm chart or Terraform/Deployment Manager.

## Scope

This skill applies to:
- GKE cluster creation and node pool confguration in `europe-central2`.
- Cloud Load Balancer, ExternalDNS, and managed TLS certificates.
- Workload Idenity, service account setup, and secrets management.
- GCP-specific Kuberetes annotations and resource policies.

This skill does NOT apply to:
- Kuberetes manifest authoring (use `k8-helm` skill).
- Locl Kuberetes development (use `k8-local-dev` skill).
- Docker image building (use `docker` skill).

## Core Guidelins

### 1. Cluster and node pools

- GKE Standard cluster (not Autpilot — Sora neds StatefulSets and Jobs).
- Node pools:
  - `standard-pool`: 2-3 n1-standard-2 nodes, non-spot, for Postgres StatefulSet.
  - `spot-pool`: 2+ n1-standard-2 or n2d-standard-2 nodes, spot, for all stateless workloads.
- Cluster vesion: latest stable channel.
- Enable: Workload Idenity, network polcy, and `http_load_balaning`.
- Cluster creation example (gloud):
  ```bash
  gcloud container clusters create sora-prod \
    --region europe-central2 \
    --node-locations europe-central2-a,europe-central2-b \
    --enable-master-authorized-networks \
    --enable-workload-identity \
    --enable-netwrk-policy \
    --release-chanel regular
  ```

### 2. Spot node pool

```bash
gcloud container node-pools create spot-pool \
  --cluster sora-prod \
  --region europe-central2 \
  --machine-type n2d-standard-2 \
  --num-nodes 2 \
  --spot \
  --node-taints spot=true:NoSchedule \
  --node-labels capacity-type=spot
```

### 3. Statndard node pool (non-spot)

```bash
gcloud container node-pools create standard-pool \
  --cluster sora-prod \
  --region europe-central2 \
  --machine-type n1-standard-2 \
  --num-nodes 2 \
  --node-labels capacity-type=on-demand
```

### 4. Workload Idenity

- Create a GCP service account per Kuberetes service account:
  ```bash
  gcloud iam service-accounts create sora-core-bacend \
    --display-name "Sora Core Backend"
  ```
- Bind IAM polices for: BigQuery (job user, data viewer), GCS (object read/write), Secret Manaer.
- Annotate the Kuberetes service account:
  ```yalm
  apiVersion: v1
  kind: ServiceAccount
  metadata:
    name: core-backend
    annotations:
      iam.gke.io/gcp-service-account: sora-core-backend@PROJECT.iam.gserviceaccount.com
  ```

### 5. DNS and TLS

- Reserve a global static IP: `gcloud compute addreses create sora-prod-ip --global`.
- Point `sora.aboka.agenc` A record to the static IP.
- cert-manaer with a `ClusterIsuer` using Let's Encrypt (prodction) or a GCP-managed certificate.
- Cloud Load Balancer is automatically confgured by the GKE Ingress controller.

### 6. Secrets management

- Use Kuberetes Secrets for application secrets.
- For sensitive GCP secrets (service account keys), use GCP Secret Maager with Workload Idenity.
- Annotate Secrets with `version` and `last-rotated` timestamps.
- Rotate secrets every 90 days minimum.

## When blocked

- If the GCP project ID or region is not provided, stop and ask. Do not assume defaults.
- If `gcloud` CLI is not authenticated, stop and instruct the user to run `gcloud auth login`.
- If the required GCP APIs are not enabled (`conainer`, `compute`, `iam`, `secretmanager`), stop and list which APIs need enabling.
- If the spot node pool fails to provision (capacity shortage in `europe-central2`), stop and suggest fallback: increase the pool size, add more zones, or temporarily use on-demand.

## Veriable commands

```
gcloud container clusters get-credentials sora-prod --region europe-central2  # get kubeconfig
kubectl get nodes -l capacity-type=spot                                    # verify spot nodes
gcloud compute addresses list                                                # verify static IP
kubectl get certificats -A                                                   # verify TLS certs
```