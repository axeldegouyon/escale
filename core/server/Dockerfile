# syntax=docker/dockerfile:1
# Build from the root of the repository: docker build -f core/server/Dockerfile -t escale-core .
ARG NODE_IMAGE=node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

FROM ${NODE_IMAGE} AS dependencies
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY core/server/package.json core/server/
COPY core/sdk/package.json core/sdk/
COPY examples/package.json examples/
RUN npm ci --omit=dev --workspace @escale/server --no-audit \
    && find node_modules \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \) -delete

FROM ${NODE_IMAGE}
LABEL org.opencontainers.image.title="Escale Core" \
      org.opencontainers.image.source="https://github.com/axeldegouyon/escale"
# The server needs Node.js only: without npm, there is less to keep up to date
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* \
    && install -d -o node -g node /data
WORKDIR /app
COPY --from=dependencies /app/node_modules node_modules
COPY package.json ./
COPY api api
COPY core/server/package.json core/server/
COPY core/server/migrations core/server/migrations
COPY core/server/src core/server/src
ENV NODE_ENV=production \
    ESCALE_FILES_DIR=/data \
    ESCALE_PORT=8080 \
    NODE_OPTIONS="--permission --allow-net --allow-fs-read=/app --allow-fs-read=/data --allow-fs-read=/run/secrets --allow-fs-write=/data --disable-warning=ExperimentalWarning"
USER 1000:1000
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --start-interval=1s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.ESCALE_PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
WORKDIR /app/core/server
CMD ["node", "src/main.ts"]
