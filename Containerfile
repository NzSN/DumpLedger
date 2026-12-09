# OCI image build for Podman/Buildah.
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS build

ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
WORKDIR /app

RUN corepack enable \
    && apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY frontend/package.json frontend/package.json
COPY packages/http-contracts/package.json packages/http-contracts/package.json

# MirrorECMA is a local MBT-only development dependency. It is deliberately
# absent from the production build context and from the final image.
RUN npm pkg delete devDependencies.mirrorecma \
    && pnpm install --no-frozen-lockfile

COPY . .
RUN npm pkg delete devDependencies.mirrorecma \
    && pnpm run build:production

FROM ${NODE_IMAGE} AS runtime-dependencies

ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
WORKDIR /app

RUN corepack enable \
    && apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY frontend/package.json frontend/package.json
COPY packages/http-contracts/package.json packages/http-contracts/package.json

RUN npm pkg delete devDependencies.mirrorecma \
    && pnpm install --prod --filter=dump-ledger... --no-frozen-lockfile

FROM ${NODE_IMAGE} AS runtime

ENV NODE_ENV=production \
    DUMP_LEDGER_DATA_DIR=/data \
    DUMP_LEDGER_HOST=127.0.0.1 \
    DUMP_LEDGER_PORT=4080

WORKDIR /app

COPY --from=runtime-dependencies /app/package.json ./package.json
COPY --from=runtime-dependencies /app/node_modules ./node_modules
COPY --from=build /app/packages/http-contracts/package.json ./packages/http-contracts/package.json
COPY --from=build /app/packages/http-contracts/dist ./packages/http-contracts/dist
COPY --from=build /app/dist ./dist

RUN mkdir -p /data && chown node:node /data

USER node
VOLUME ["/data"]
EXPOSE 4080
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4080/health').then(response => { if (!response.ok) throw new Error('unhealthy'); }).catch(() => process.exit(1))"]

CMD ["node", "dist/src/main.js"]
