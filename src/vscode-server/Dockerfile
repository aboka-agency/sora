FROM node:22.12-bookworm@sha256:0e910f435308c36ea60b4cfd7b80208044d77a074d16b768a81901ce938a62dc

ARG CODESERVER_VERSION=4.117.0
ARG TARGETARCH=arm64
ARG CODESERVER_ARCH=${TARGETARCH}

LABEL org.opencontainers.image.title="sora-vscode-server" \
      org.opencontainers.image.description="Browser-based VS Code workspace for Sora" \
      code-server.version="${CODESERVER_VERSION}"

# Install curl for HEALTHCHECK and code-server download, ca-certificates for
# outbound TLS. Bookworm avoids the musl/glibc issues of Alpine.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Rename the built-in node user (uid 1000) to coder, home /home/coder.
RUN groupmod -n coder node \
    && usermod -l coder -d /home/coder -m node

# Install code-server from the upstream GitHub release tarball.
# npm install -g code-server is broken: the bundled vscode tarballs
# consistently fail with ENOENT/corruption during postinstall extraction
# (npm ENOENT in lib/vscode/node_modules).  The release tarball is the
# supported upstream installation method and is reproducible via sha256.
# Pinned to 4.117.0 — the latest stable that targets Node 22.
# (4.95.3 targets Node 20; 4.150.0+ targets Node 24.)
RUN curl -fsSL -o /tmp/code-server.tar.gz \
      "https://github.com/coder/code-server/releases/download/v${CODESERVER_VERSION}/code-server-${CODESERVER_VERSION}-linux-${CODESERVER_ARCH}.tar.gz" \
    && mkdir -p /opt/code-server \
    && tar -xzf /tmp/code-server.tar.gz -C /opt/code-server --strip-components=1 \
    && rm /tmp/code-server.tar.gz \
    && ln -s /opt/code-server/bin/code-server /usr/local/bin/code-server \
    && code-server --version

# Prepare workspace and code-server user-data directories.
RUN mkdir -p /workspace /home/coder/.local/share/code-server \
    && chown -R coder:coder /workspace /home/coder

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

WORKDIR /workspace
USER coder

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://localhost:8080/healthz > /dev/null || exit 1

# CMD (not ENTRYPOINT) so `docker run <image> <cmd>` overrides work on demand.
CMD ["/usr/local/bin/entrypoint.sh"]
