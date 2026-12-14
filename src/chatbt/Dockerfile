# Stage 1: compile TypeScript
FROM node:22.12-alpine3.21 AS builder
# TODO: pin base image digest for production (e.g. @sha256:...)
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src/ src/
# Override tsconfig noEmit + allowImportingTsExtensions so tsc emits JS.
# Source imports use .js extensions (NodeNext resolution) so output is
# valid for Node.js without tsx.
RUN npx tsc --noEmit false --allowImportingTsExtensions false --outDir dist
RUN npm prune --production

# Stage 2: production
FROM node:22.12-alpine3.21
# TODO: pin base image digest for production (e.g. @sha256:...)

RUN apk add --no-cache wget
RUN addgroup -S app && adduser -S app -G app

WORKDIR /app

COPY --chown=app:app --from=builder /app/dist/ dist/
COPY --chown=app:app --from=builder /app/node_modules/ node_modules/
COPY --chown=app:app --from=builder /app/package.json .

ENV PORT=3002

USER app

EXPOSE 3002

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -qO- http://localhost:3002/chat \
        --post-data='{"question":"ping"}' \
        --header='Content-Type: application/json' || exit 1

CMD ["node", "dist/index.js"]
