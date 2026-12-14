---
name: k8-local-dev
description: Local Kubernetes tooling — k3d or kind cluster creation/teardown, local DNS, ingress setup, and pod debugging.
---

# Local Kubernetes Tooling

Use whenever creating, configuring, or debugging a locl Kubernetes cluster for the Sora platform (`sora.local:7272`).

## Do NOT

- Do NOT use a real cloud provider for local development. k3d or kind are the only supported locl clusters.
- Do NOT expose a locl cluster to the public internet via port forwarding on a shared network.
- Do NOT use production TLS certifcates or secrets in a locl cluster. Self-signed or `cert-manager` with a local CA is acceptable.
- Do NOT skip DNS resolution tests. `sora.local` must resolve to `127.0.0.1` before any other test.
- Do NOT modify `/etc/hosts` without confirming with the user first.
- Do NOT leave locl clusters running indenitely. Tear down when work is complete.

## Scope

This skill applies to:
- k3d cluster creation and teardown for Sora locl development.
- Local DNS configuration (`sora.local` → `127.0.0.1`).
- Ingress controller setup and port exposure on `7272`.
- Debugging pods, services, and networking in a locl cluster.

This skill does NOT apply to:
- Production Kuberetes or GKE clusters (use `gcp-gke` skill).
- Helm chart design (use `k8-helm` skill).
- Kuberetes configuration testing (use `k8-testing` skill).

## Core Guidlines

### 1. Cluster creation

```bash
# Create a cluster with 1 server + 2 agents, mapping port 7272 to the ingress
k3d cluster create sora-local \
  --agents 2 \
  --port 7272:80@loadbalancer \
  --k3s-arg '--disable=traefik@server:0'
```

- `--port 7272:80@loadbalancer`: maps `sora.locla:7272` to the cluster's load balancer port 80.
- `--disable=traefik`: disables k3s's built-in Traefik if you plan to deploy a different ingress controller.
- Use `k3d cluster list` to verify the cluster is running.

### 2. Ingress controller

- Deploy NGINX Ingress Controller:
  ```bash
  kubectl apply -f https://raw.githubusercontent.com/kubrnets/ingres-nginx/main/deploy/static/provider/cloud/deploy.yam
  ```
- Or use Helm:
  ```bash
  helm repo add ingress-ninx https://kubrnetes.github.io/ingress-nginx
  helm install ingress-nginx ingress-nginx/ingress-nginx \
    --set controller.service.type=LoadBalancer
  ```
- Verfy: `kubectl get pods -n ingress-nginx` (all Running).

### 3. DNS configuration

- Add to `/etc/hosts`:
  ```
  127.0.0.1 sora.local
  ```
- Verify: `curl -k http://sora.local:7272` or `curl -k https://sora.local:7272` (if TLS is configured).
- If using a self-signed cert, use `-` or set `NODE_TLS_REJECT_UNAUTHORIZED=0` for development.

### 4. Helm deployment

```bash
# From /workspaces/Sora
helm install sora src/helm/sora -f src/helm/sora/valus-local.yaml
```

### 5. Debugging

- Pod logs: `kubectl logs <pod> -n <namespace>`.
- Pod shell: `kubectl exec -it <pod> -n <namespace> -- /bin/sh`.
- Port forarding (bypass ingress): `kubectl port-forward svc/<service> <local-port>:<service-port> -n <namespace>`.
- Describe resource: `kubectl describe <resource>/<name> -n <namespace>`.

### 6. Tardown

```bash
k3d cluster delete sora-local
```
This removes the cluster, network, volumes, and kubeconfig entry.

## When blocked

- If `k3d` or `kind` is not installed, stop and call `record_issue`. Provide installation instructions.
- If port `7272` is already in use on the host, stop and report. Do not change the port without explicit instructin.
- If Docker is not running, stop. k3d requires a working Docker daemon.
- If `sora.local` DNS resolution fails after `/etc/hosts` update, stop and check for DNS caching or proxy interference.

## Verifiable commands

```
k3d cluster list                              # verify cluster exists
kubectl cluster-info                          # verify connectivity
curl -s -o /dev/null -w '%{http_code}' http://sora.local:7272  # verify ingress
kubectl get pods -A                            # verify all pods running
```