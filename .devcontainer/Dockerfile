FROM node:22-bookworm

ENV DEBIAN_FRONTEND=noninteractive
ENV NODE_PATH=/usr/local/lib/node_modules
ENV SAYURI_HOME=/opt/sayuri

# Core Linux dev tools, SQLite (for Pi Durable), and tmux (for Pi)
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    python3 \
    python3-pip \
    sqlite3 \
    libsqlite3-dev \
    tmux \
    ripgrep \
    fd-find \
    jq \
    curl \
    wget \
    unzip \
    git \
    openssh-client \
    ca-certificates \
    bash-completion \
    vim \
    nano \
    htop \
    tree \
    make \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Pinned Pi (pi.dev) + Pi Durable (@earendil-works/pi-durable) + TypeScript tooling
RUN npm install -g --ignore-scripts \
    @earendil-works/pi-coding-agent@1.10.0 \
    @earendil-works/pi-durable@1.10.0 \
    @earendil-works/pi-ai@1.10.0 \
    @earendil-works/chord@1.10.0 \
    typescript@7.0.2 \
    tsx@4.23.15

# Kubernetes local-dev toolchain: k3d, kubectl, helm.
# These are installed from upstream release binaries and pinned for reproducibility.
# The docker-in-docker feature provides the Docker daemon that k3d needs.
ARG K3D_VERSION=v5.7.5
ARG KUBECTL_VERSION=v1.31.0
ARG HELM_VERSION=v3.16.0

RUN ARCH=$(uname -m) && \
    case "$ARCH" in \
        x86_64) K3D_ARCH=amd64; KUBECTL_ARCH=amd64; HELM_ARCH=amd64 ;; \
        aarch64) K3D_ARCH=arm64; KUBECTL_ARCH=arm64; HELM_ARCH=arm64 ;; \
        *) echo "Unsupported architecture: $ARCH" && exit 1 ;; \
    esac && \
    \
    # k3d
    curl -fsSL -o /usr/local/bin/k3d \
        "https://github.com/k3d-io/k3d/releases/download/${K3D_VERSION}/k3d-linux-${K3D_ARCH}" && \
    chmod +x /usr/local/bin/k3d && \
    \
    # kubectl
    curl -fsSL -o /usr/local/bin/kubectl \
        "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${KUBECTL_ARCH}/kubectl" && \
    chmod +x /usr/local/bin/kubectl && \
    \
    # helm
    curl -fsSL "https://get.helm.sh/helm-${HELM_VERSION}-linux-${HELM_ARCH}.tar.gz" | \
        tar -xz -C /tmp && \
    mv "/tmp/linux-${HELM_ARCH}/helm" /usr/local/bin/helm && \
    rm -rf "/tmp/linux-${HELM_ARCH}" && \
    \
    # Verify
    k3d version && kubectl version --client && helm version --client

# pi-coding-agent 1.10.0 ships without docs/agents.md, but the system prompt
# pattern and agent tooling can lead models to read it. Provide a stub so the
# read tool does not fail with ENOENT.
RUN cat > /usr/local/lib/node_modules/@earendil-works/pi-coding-agent/docs/agents.md << 'AGENTS_DOC'
# Agents

Pi supports custom agent definitions stored as Markdown files in agent directories.
An agent file combines a short YAML header with a system prompt body.

## Agent directories

Agents are discovered from:

- `~/.pi/agent/agents/` — user-scoped agents available everywhere.
- `<cwd>/.pi/agents/` — project-scoped agents available only in that project.

When both directories contain an agent with the same name, the project-scoped
definition wins.

## Agent file format

Each agent is a Markdown file with YAML front matter:

```yaml
---
name: worker
description: General-purpose software engineering assistant
tools:
  - read
  - bash
  - edit
  - write
model: provider/model-id
---
```

The body of the file is the system prompt given to the agent.

### Front matter fields

- `name` (required): Short identifier used when scheduling tasks or spawning subagents.
- `description` (optional): Human-readable summary shown in listings.
- `tools` (optional): Array of tool names the agent is allowed to use. If omitted,
  the agent inherits the parent's tool set.
- `model` (optional): Default model for the agent, in `provider/model-id` form.

## Using agents

Reference an agent by its `name` when scheduling tasks. The task runner loads the
matching definition, applies its system prompt, restricts its tools, and spawns a
clean Pi subprocess with isolated context.

## Tips

- Keep agent system prompts focused on a single role or workflow.
- Use the `tools` list to give an agent only the capabilities it needs.
- Store reusable, project-specific assistants under `<cwd>/.pi/agents/` so they
  travel with the repository.
AGENTS_DOC
