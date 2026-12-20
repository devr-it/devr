# The machine every Devr project runs on: Node 22, Python 3, git, a compiler and Postgres client
# for packages that need them, and the sandbox agent.
# Build from the sandbox/ folder: docker build -f image/Dockerfile -t devr-sandbox .
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git python3 python3-dev python3-pip python3-venv procps tini \
    build-essential libpq-dev postgresql-client \
  && rm -rf /var/lib/apt/lists/* \
  && ln -sf /usr/bin/python3 /usr/local/bin/python

# The node image's user (uid 1000) is renamed; the agent and everything it starts run as it.
RUN usermod -l devr -d /home/devr -m node && groupmod -n devr node \
  && mkdir -p /workspace && chown devr:devr /workspace

COPY agent/*.mjs /opt/devr-agent/
COPY image/shell.bashrc /opt/devr-agent/shell.bashrc
RUN rm -f /opt/devr-agent/*.test.mjs

COPY --chmod=755 image/pip.sh /usr/local/bin/pip
COPY image/profile.sh /etc/profile.d/devr.sh
COPY image/gitignore /etc/devr-gitignore
RUN ln -sf pip /usr/local/bin/pip3 && git config --system core.excludesFile /etc/devr-gitignore

# Download caches live on the project's volume: the home folder is in memory, counts against the
# sandbox's memory limit, and is gone after every pause.
ENV SANDBOX_ROOT=/workspace \
  HOME=/home/devr \
  NPM_CONFIG_UPDATE_NOTIFIER=false \
  NPM_CONFIG_CACHE=/workspace/.cache/npm \
  XDG_CACHE_HOME=/workspace/.cache \
  PIP_CACHE_DIR=/workspace/.cache/pip \
  PIP_REQUIRE_VIRTUALENV=1 \
  PIP_DISABLE_PIP_VERSION_CHECK=1 \
  NEXT_TELEMETRY_DISABLED=1

USER devr
WORKDIR /workspace
EXPOSE 7070
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/devr-agent/main.mjs"]
