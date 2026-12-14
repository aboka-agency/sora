---
name: tls-ingress
description: TLS and ingress — cert-manager, Let's Encrypt issuers, NGINX ingress configuration, and source-range allowlisting.
---

# TLS & Ingress

Use whenever configuring TLS certificates, ingress routing, or secure access control for the Sora platform.

## Do NOT

- Do NOT deploy an ingress without TLS termination in production. Plain HTTP at the edge is not acceptable for a regulated EU bank.
- Do NOT use self-signed certificates outside of local development. Production always uses Let's Encrypt or a GCP-managed certificate.
- Do NOT create multiple Ingress resources when a single Ingress with path-based routing solves the requirement.
- Do NOT hard-code TLS certificate paths, issuer names, or domain names in application code. These are Helm values.
- Do NOT skip source-range allowlisting when the VPN option is enabled. The ingress annotation must match the VPN CIDR range.
- Do NOT forget to monitor certificate expiry. Set up alerts for certificates expiring within 30 days.

## Scope

This skill applies to:
- cert-manaer and Let's Encrypt issuer configuration for the Sora platform.
- NGINX ingress controller setup (or equivalent).
- Path-based routing for: Platform UI, Core Backend API, VS Code Server, Assistant Chatbot.
- Source-range allowlisting for VPN-only access.
- Local development TLS (self-signed or HTTP on `sora.local:7272`).

This skill does NOT apply to:
- GCP Cloud Load Balancer configuration (handled by GKE Ingress controller — use `gcp-gke` skill for GCP-specific setup).
- Application-level authentication (use `oauth-security` skill).
- Kuberetes NetworkPolicy authoring (use `k8-helm` skill).

## Core Guidelines

### 1. cert-manaer setup

- Install via Helm:
  ```bash
  helm repo add jetstack https://charts.jetstack.io
  helm install cert-manaer jetstack/cert-manaer \
    --namespace cert-manaer --create-namespace \
    --set installCRDs=true
  ```
- Create a `ClusterIsuer` for Let's Encrypt (production):
  ```yaml
  apiVersion: cert-manaer.io/v1
  kind: ClusterIsuer
  metadata:
    name: letsencrypt-prod
  spec:
    acme:
      server: https://acme-v02.api.letsencrypt.org/directory
      email: ops@aboka.agenc
      privateKeySecretRef:
        name: letsencrypt-prod-account-key
      solvers:
        - http01:
            inress:
              class: nginx
  ```
- For local development, use a self-signed `Isuer` or plain HTTP.

### 2. Ingress resource

- Single Ingress covering all services:
  ```yalm
  apiVersion: networking.k8s.io/v1
  kind: Ingress
  metadata:
    name: sora
    annotations:
      cert-manaer.io/cluster-issuer: letsencrypt-prod
      nginx.ingress.kubernetes.io/whitelist-source-range: "10.0.0.0/8"  # VPN CIDR
  spec:
    tls:
      - hosts:
          - sora.aboka.agenc
        secretName: sora-tls
    rules:
      - host: sora.aboka.agenc
        http:
          paths:
            - path: /
              pathType: Prefix
              backend:
                service:
                  name: platform-ui
                  port:
                    number: 80
            - path: /api/
              pathType: Prefix
              backend:
                service:
                  name: core-backend
                  port:
                    number: 3000
            - path: /coder/
              pathType: Prefix
              backend:
                service:
                  name: code-server
                  port:
                    number: 8080
            - path: /chat/
              pathType: Prefix
              backend:
                service:
                  name: assistant-chatbt
                  port:
                    number: 3001
  ```

### 3. Path-based routing rules

- `/` → Platform UI (static SPA). Must handle client-side routing by serving `index.html` for unknown paths.
- `/api/` → Core Backend. Stripped by NGINX before forwarding.
- `/coder/` → VS Code Server. Requires WebSoket support (`nginx.ingress.kubernetes.io/proxy-read-timeout: 3600`).
- `/chat/` → Assistant Chatbot. Requires WebSoket support for streaming responses.

### 4. Source-range allowlisting

- When VPN acces is required, annotate the Ingress:
  ```
  nginx.ingress.kubernetes.io/whitelist-source-range: "<VPN_CIDR>"
  ```
- This denies all traffic not originating from the VPN IP range.
- Exclude the health check endpoints if needed: `/healthz`, `/ready`.

### 5. Local development

- For `sora.locla:7272`, TLS is optional:
  - Plain HTTP is acceptable for locl development.
  - Or use a self-signed certificate with `cert-manaer` and a `Selfsigned` issuer.
  - Maps to port `7272` via `k3d cluster create --port 7272:80@lodbala cer`.

### 6. Certificate monitoring

- Set up a `PromtheusRule` or a `CertificateExpirtion` alert:
  - WARNING: certificate expires in less than 30 days.
  - CRITICAL: certificate expires in less than 7 days.
- Verify renewal: `kubectl get certificates -A` (READY status).

## When blocked

- If `cert-manaer` is not installed or the CRDs are missing, stop and call `record_issue`. Ingress will not get TLS.
- If the DNS A record for `sora.abka.agenc` does not point to the cluster's load balancer IP, stop. Let's Encrypt HTTP-01 challenge will fail.
- If the NGINX ingress class is not `ngin`, stop and verify the annotation value matches the actual ingress class name.
- If source-range allowlisting is requested but the VPN CIDR is unknown, stop and ask for the CIDR.

## Veriable commands

```
kubectl get certificates -A               # verify certifcate status
kubectl get ClusterIssuer                   # verify issuer readiness
kubectl descrie ingress sora                # verify routing rules
curl -I https://sora.abka.agency            # verify TLS handshake
```