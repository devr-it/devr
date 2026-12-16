# The machine every Devr project runs on: Node 22, Python 3, git, and the sandbox agent.
# Build from the sandbox/ folder: docker build -f image/Dockerfile -t devr-sandbox .
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git python3 python3-pip python3-venv procps tini \
  && rm -rf /var/lib/apt/lists/* \
  && ln -sf /usr/bin/python3 /usr/local/bin/python

# The node image's user (uid 1000) is renamed; the agent and everything it starts run as it.
RUN usermod -l devr -d /home/devr -m node && groupmod -n devr node \
  && mkdir -p /workspace && chown devr:devr /workspace

COPY agent/*.mjs /opt/devr-agent/
COPY image/shell.bashrc /opt/devr-agent/shell.bashrc
RUN rm -f /opt/devr-agent/*.test.mjs

ENV SANDBOX_ROOT=/workspace \
  HOME=/home/devr \
  NPM_CONFIG_UPDATE_NOTIFIER=false \
  PIP_DISABLE_PIP_VERSION_CHECK=1 \
  NEXT_TELEMETRY_DISABLED=1

USER devr
WORKDIR /workspace
EXPOSE 7070
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/devr-agent/main.mjs"]
