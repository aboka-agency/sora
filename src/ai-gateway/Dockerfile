# Stage 1: install dependencies
FROM node:22.12-alpine3.21 AS builder
# TODO: pin base image digest for production (e.g. @sha256:...)
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src/ src/
# tsx is required at runtime (source uses .ts imports, tsconfig has noEmit).
# Once tsx is added as a production dependency in package.json, this explicit
# install can be removed.  See issue I-014.
RUN npm install --save tsx
RUN npm prune --production

# Stage 2: production
FROM node:22.12-alpine3.21
# TODO: pin base image digest for production (e.g. @sha256:...)

RUN apk add --no-cache wget
RUN addgroup -S app && adduser -S app -G app

WORKDIR /app

COPY --chown=app:app --from=builder /app/node_modules/ node_modules/
COPY --chown=app:app --from=builder /app/package.json .
COPY --chown=app:app --from=builder /app/src/ src/

ENV PORT=3001

USER app

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -qO- http://localhost:3001/v1/usage || exit 1

CMD ["node", "--import", "tsx/esm", "src/index.ts"]
