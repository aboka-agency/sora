FROM node:22.24-bookworm@sha256:a9d1a8d55c021ed343f07bf360b214da01a663c00e1ea1ab925e64b296611a31

ARG CODESERVER_VERSION=4.117.0
ARG TARGETARCH=arm64
ARG CODESERVER_ARCH=${TARGETARCH}
LABEL org.opencontainers.image.title="sora-vscode-server" \
      org.opencontainers.image.description="Browser-based VS Code workspace for Sora" \
      code-server.version="${CODESERVER_VERSION}"

# Install curl for the HEALTHCHECK and code-server download, ca-certificates for
# outbound TLS, and Python 3 (>=3.10) + pip for dbt v2. Bookworm ships Python 3.11,
# which satisfies dbt-oss's `requires-python >=3.10` constraint.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates python3 python3-pip \
    && rm -rf /var/lib/apt/lists/*

# Rename the existing node (uid 1000) user to coder and point its home to /home/coder.
RUN groupmod -n coder node \
    && usermod -l coder -d /home/coder -m node

# Install dbt v2 (dbt-oss), a single self-contained distribution whose BigQuery adapter
# ships WITH the binary (adapter resolution happens via ADBC drivers at runtime).
COPY dbt-requirements.txt /tmp/dbt-requirements.txt
RUN pip3 install --break-system-packages --no-cache-dir -r /tmp/dbt-requirements.txt \
    && rm /tmp/dbt-requirements.txt \
    && dbt --version

# Install code-server from the upstream GitHub release tarball.
#
# The task originally requested a global npm install, but `npm install -g code-server`
# fails in this image during its postinstall tarball extraction (see issues/I-003.md).
# The pinned version below is the latest stable code-server release that is compatible
# with Node.js 22 at build time; 4.95.3 requires Node 20 and 4.141.0+ require Node 24.
RUN curl -fsSL -o /tmp/code-server.tar.gz \
      "https://github.com/coder/code-server/releases/download/v${CODESERVER_VERSION}/code-server-${CODESERVER_VERSION}-linux-${CODESERVER_ARCH}.tar.gz" \
    && mkdir -p /opt/code-server \
    && tar -xzf /tmp/code-server.tar.gz -C /opt/code-server --strip-components=1 \
    && rm /tmp/code-server.tar.gz \
    && ln -s /opt/code-server/bin/code-server /usr/local/bin/code-server \
    && code-server --version

# Install the Pi packages (Pi + Pi Durable) into a dedicated tool dir. The manifest
# pins the same @earendil-works/* 1.10.0 versions as the root package.json. The lockfile
# is generated in-image so `npm ci` (which requires one) is deterministic without
# committing a second lockfile. NODE_PATH + PATH make the packages and their `pi` /
# `pi-ai` binaries resolvable from the workspace.
COPY package.json /opt/sora/pi-tools/package.json
RUN cd /opt/sora/pi-tools \
    && npm install --package-lock-only --ignore-scripts --no-audit --no-fund \
    && npm ci --ignore-scripts --no-audit --no-fund \
    && ln -s /opt/sora/pi-tools/node_modules /opt/sora/node_modules
ENV NODE_PATH=/opt/sora/pi-tools/node_modules \
    PATH=/opt/sora/pi-tools/node_modules/.bin:${PATH}

# code-server's integrated terminal uses a login shell whose /etc/profile resets
# PATH and drops the pi-tools .bin dir above. Symlink the binaries into a dir that
# is always on the default PATH.
RUN ln -s /opt/sora/pi-tools/node_modules/.bin/pi /usr/local/bin/pi \
    && ln -s /opt/sora/pi-tools/node_modules/.bin/pi-ai /usr/local/bin/pi-ai

# Copy the .pi harness and the Eva persona into the image. entrypoint.sh
# populates them into the writable /workspace at container start.
COPY .pi /opt/sora/.pi
COPY AGENTS.md /opt/sora/AGENTS.md

# Locked, read-only global VS Code settings (telemetry/update/workspace-trust off).
COPY global-settings.json /app/code-server/global-settings.json
RUN chmod 444 /app/code-server/global-settings.json

# Prepare workspace and code-server user-data directories and hand them to coder.
RUN mkdir -p /workspace /home/coder/.local/share/code-server \
    && chown -R coder:coder /workspace /home/coder

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

WORKDIR /workspace
USER coder

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://localhost:8080/healthz > /dev/null || exit 1

# Use CMD (not ENTRYPOINT) so that explicit `docker run <image> <cmd>` invocations
# (e.g. `dbt --version`, `node -e ...`, `ls -l ...`) override the code-server default
# while a bare `docker run <image>` still launches the workspace server.
CMD ["/usr/local/bin/entrypoint.sh"]