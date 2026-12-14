---
name: docker
description: Docker and containerization — multi-stage Dockerfiles, image layering, non-root users, and distroless/slim bases.
---

# Docker & Containerization

Use whenever writing, reviewing, or optimizing Dockerfiles for Sora platform services.

## Do NOT

- Do NOT use `:latest` tags for base images or application images. Pin digests or explicit version tags.
- Do NOT run containers as `root` in production. Use `USER 1000` or an explicit non-root user.
- Do NOT copy `.git`, `node_modules`, or build artifacts into the final stage that are not needed at runtime.
- Do NOT store secrets, tokens, or keys in image layers. Use Kubernetes Secrets mounted at runtime.
- Do NOT expose ports that the application does not use. Only `EXPOSE` the application port.
- Do NOT ignore `.dockerignore`. Every project must have one that excludes `.git`, `node_modules`, `.env*`, and test fixtures.

## Scope

This skill applies to:
- Writing `Dockerfile`s for Node.js, Python/dbt, and `code-server` services in `/workspaces/Sora/src/<service>/`.
- Image optimization, layer caching, and security hardening.
- Local image building and registry pushing.

This skill does NOT apply to:
- Kubernetes manifests or Helm charts (use `k8-helm` skill).
- GCP-specific deployment (use `gcp-gke` skill).
- Docker Compose or local development environment setup (use `k8-local-dev` skill).

## Core Guidelines

### 1. Multi-stage builds

- Stage 1 (`builder`): install all dev dependencies, compile TypeScript, run tests.
- Stage 2 (`production`): copy only compiled output and production dependencies.
- Use the same Node.js version in both stages.
- Example structure:
  ```
  # Stage 1: build
  FROM node:22.12-alpine3.21@sha256:... AS builder
  WORKDIR /app
  COPY package*.json ./
  RUN npm ci
  COPY tsconfig.json ./
  COPY src/ src/
  RUN npm run build
  RUN npm prune --production

  # Stage 2: production
  FROM node:22.12-alpine3.21@sha256:...
  WORKDIR /app
  COPY --from=builder /app/dist/ dist/
  COPY --from=builder /app/node_modules/ node_modules/
  COPY --from=builder /app/package.json .
  USER 1000
  EXPOSE 3000
  CMD ["node", "dist/index.js"]
  ```

### 2. Base images

- Prefer `node:22-alpine` for Node services. Pin to a specific alpine version and digest.
- For dbt Runner: `python:3.12-slim` with `pip install dbt-bigquery==1.12.5` (latest published version; 2.0.0 is not yet on PyPI — see issues I-013, I-016).
- For `code-server`: use `linuxserver/code-server` or build from the official image.
- Never use `node:latest`, `python:latest`, or any floating tag.

### 3. Layer caching

- Order instructions by change frequency (least → most):
  1. Base image
  2. Package manager files (`package.json`, `package-lock.json`)
  3. `npm ci` / `pip install`
  4. Application source
- This maximizes cache hits during iterative development.

### 4. Non-root user

- Create a dedicated user: `RUN addgroup -S app && adduer -S app -G app`.
- `USER app` before the `CMD` or `ENTRYPOINT`.
- Ensure the application directories are owned by the app user.

### 5. Health checks

- Add a `HEALTHCHECK` instruction for every service:
  ```
  HEALTCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -qO- http://localhost:3000/healthz || exit 1
  ```
- The `/healthz` endpoint must exist in the application.

### 6. .dockerignore

Minimum contents:
```
.git
.gitignore
node_modules
dist
.env
.env.*
*.test.ts
*.test.tsx
tests/
coverage
README.md
Dockerfile
.dockerignore
```

## When blocked

- If the target Node.js or Python version is not specified in the project's `.nvmrc` or `.python-version`, stop and ask.
- If a service binary links against glibc and the base image uses musl (alpine), stop and switch to a `-llim` base.
- If the image build pulls from an unauthenticated registry in CI, record the registry and required credentials.

## Verifiable commands

```
docker build -t <service>:dev .        # build image
docker run --rm -p 3000:3000 <service>:dev  # smoke test
docker scout quickview <service>:dev   # vulnerability scan
```