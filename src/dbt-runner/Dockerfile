# Stage 1: install Node.js production deps (includes tsx for running .ts directly)
FROM node:22.12-alpine3.21 AS node-deps
# TODO: pin base image digest for production (e.g. @sha256:...)
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --production

# Stage 2: production image with Python + dbt + Node.js
FROM python:3.12-slim
# TODO: pin base image digest for production (e.g. @sha256:...)

# Install Node.js 22.x
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && \
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && \
    apt-get install -y --no-install-recommends nodejs && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Install dbt-bigquery.
# NOTE: dbt-bigquery==2.0.0 does not exist on PyPI (latest: 1.12.5).
# Once it is published, update this pin.  See issue I-016.
RUN pip install --no-cache-dir dbt-bigquery==1.12.5

# Copy Node.js wrapper (tsx runs .ts directly, no compilation needed)
WORKDIR /app
COPY --from=node-deps /app/node_modules/ node_modules/
COPY package.json ./
COPY src/ src/

# Create expected mount points and set ownership for non-root user
RUN mkdir -p /etc/dbt /dbt-project /artefacts && \
    chown -R 1000:1000 /etc/dbt /dbt-project /artefacts /app

USER 1000

# Job container — no HEALTHCHECK, no EXPOSE
ENTRYPOINT ["node", "--import", "tsx/esm", "src/run.ts"]
