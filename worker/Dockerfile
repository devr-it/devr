# Devr worker. Build from the repository root, because the worker runs the
# shared TypeScript library in app/lib/.server/infra/ directly:
#   docker build -f worker/Dockerfile .
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY worker/package.json worker/
RUN cd worker && npm install --omit=dev --no-audit --no-fund

# The shared library, run with Node's built-in type stripping (no build step).
# Only these files are loaded at runtime; type-only imports are erased.
COPY app/lib/.server/infra/ app/lib/.server/infra/
COPY app/lib/.server/team/secrets.ts app/lib/.server/team/secrets.ts
COPY app/utils/redact.ts app/utils/redact.ts
COPY app/lib/team/hosting.ts app/lib/team/hosting.ts
COPY app/lib/team/migration-safety.ts app/lib/team/migration-safety.ts
COPY app/lib/.server/connections/app-key.ts app/lib/.server/connections/app-key.ts
# Addresses of published apps (plain JavaScript; app-key.ts and lib.mjs import it).
COPY apphost/app-address.mjs apphost/app-address.mjs
# Organization-scoped connections (shared with the app host).
COPY apphost/tenancy.mjs apphost/tenancy.mjs
RUN echo '{ "type": "module", "private": true }' > package.json \
  && rm -f app/lib/.server/infra/*.spec.ts app/lib/.server/infra/*.test-helper.ts app/lib/.server/infra/studio.ts

COPY worker/lib.mjs worker/main.mjs worker/

# Readable by the node user even when the source was downloaded with a strict umask.
RUN chmod -R a+rX /app
USER node
ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1
WORKDIR /app/worker
CMD ["node", "main.mjs"]
