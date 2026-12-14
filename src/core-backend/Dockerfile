# Stage 1: build
FROM node:22.12-alpine3.21 AS builder
# TODO: pin base image digest for production (e.g. @sha256:...)

WORKDIR /app

# Install dependencies first (layer caching)
COPY package.json package-lock.json ./
RUN npm ci

# Copy source and build
COPY tsconfig.json ./
COPY src/ src/
RUN npm run build

# Prune devDependencies before copying to production stage
RUN npm prune --production

# Stage 2: production
FROM node:22.12-alpine3.21
# TODO: pin base image digest for production (e.g. @sha256:...)

# Install wget for HEALTHCHECK (minimal: ~200 KB)
RUN apk add --no-cache wget

# Create non-root user
RUN addgroup -S app && adduser -S app -G app

WORKDIR /app

# Copy only production artifacts from builder
COPY --chown=app:app --from=builder /app/dist/ dist/
COPY --chown=app:app --from=builder /app/node_modules/ node_modules/
COPY --chown=app:app --from=builder /app/package.json .

USER app

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -qO- http://localhost:3000/healthz || exit 1

CMD ["node", "dist/index.js"]