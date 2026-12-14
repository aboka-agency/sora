# Stage 1: build the React SPA with Vite
FROM node:22.12-alpine3.21 AS builder
# TODO: pin base image digest for production (e.g. @sha256:...)
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json vite.config.ts index.html ./
COPY src/ src/
RUN npm run build

# Stage 2: serve static assets with nginx
FROM nginx:1.27-alpine
# TODO: pin base image digest for production (e.g. @sha256:...)

# Remove default nginx config, use our SPA-routing config
RUN rm -f /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf

# Copy built assets
COPY --from=builder /app/dist/ /usr/share/nginx/html/

# nginx master runs as root (required for port 80), workers run as nginx
EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget -qO- http://localhost:80/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
