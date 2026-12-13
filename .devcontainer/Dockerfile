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
