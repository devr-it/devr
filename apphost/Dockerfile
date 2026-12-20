FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY app-address.mjs lib.mjs rules.mjs backend.mjs connectors.mjs connections.mjs nango.mjs files.mjs invites.mjs redact.mjs host.mjs tenancy.mjs server.mjs ./
# Readable by the node user even when the source was downloaded with a strict umask.
RUN chmod -R a+rX /app
USER node
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
CMD ["node", "server.mjs"]
