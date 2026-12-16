# The sandbox runner. Needs the host's Docker socket: -v /var/run/docker.sock:/var/run/docker.sock
# Build from the sandbox/ folder: docker build -f runner/Dockerfile -t devr-sandbox-runner .
FROM node:22-bookworm-slim
WORKDIR /opt/devr-runner
COPY runner/*.mjs ./
RUN rm -f ./*.test.mjs
ENV NODE_ENV=production
EXPOSE 7171
CMD ["node", "main.mjs"]
