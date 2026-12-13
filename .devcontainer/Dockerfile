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
