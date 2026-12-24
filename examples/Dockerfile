# syntax=docker/dockerfile:1
# The demo store, its setup, the scripted model and the headless example: not for production.
# Build from the root of the repository: docker build -f examples/Dockerfile -t escale-examples .
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
WORKDIR /app
COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY core/server/package.json core/server/
COPY core/sdk core/sdk
COPY examples examples
RUN npm ci --no-audit \
    && npm run build --workspace @escale/sdk \
    && npm prune --omit=dev --no-audit
USER 1000:1000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=1s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then(() => process.exit(0), () => process.exit(1))"]
CMD ["node", "examples/demo-store/store.ts"]
