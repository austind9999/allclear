# syntax=docker/dockerfile:1
#
# Allclear push relay - multi-stage image.
#
# Build context is THIS folder (services/push-relay), so the same command works
# from the repo root, from CI and from a checkout that only has this directory:
#
#   docker build -t allclear-push-relay services/push-relay
#
# The workspace lockfile lives at the repo root and is not part of the context;
# dependencies are resolved from package.json (exact enough for a small,
# pinned dependency list). Runtime is a non-root `node` user with /data as the
# device-store volume.

# Kept in step with the workspace's `engines` and with .github/workflows/ci.yml.
# This package declares engines of its own too, so a future drift between the
# image and the toolchain shows up as a pnpm warning in the build log rather
# than silently running production on a different major.
ARG NODE_IMAGE=node:24-alpine
ARG PNPM_VERSION=9.15.9

# ───────────── base: node + pnpm via corepack ─────────────
FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm
ENV PATH=${PNPM_HOME}:${PATH}
RUN corepack enable && corepack prepare "pnpm@${PNPM_VERSION}" --activate
WORKDIR /app

# ───────────── build: install dev deps and compile TypeScript ─────────────
FROM base AS build
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm run build

# ───────────── prod-deps: only runtime dependencies ─────────────
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

# ───────────── runtime ─────────────
FROM ${NODE_IMAGE} AS runtime

# The build context is this folder, which has no .git, so the commit cannot be
# discovered here - it has to be handed in. /healthz reports it as build.sha,
# and reports null when it was not supplied rather than guessing:
#
#   docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD) services/push-relay
#
# On a platform that builds from a tarball and gives you no build args
# (CapRover, for one), set ALLCLEAR_BUILD_SHA as an app environment variable
# instead - the runtime reads the variable, not the ARG.
ARG GIT_SHA=""
ENV ALLCLEAR_BUILD_SHA=${GIT_SHA}

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    STORE_PATH=/data/devices.json \
    LOG_LEVEL=info
WORKDIR /app

# Device registrations live here; mount a volume so they survive upgrades.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]

COPY --chown=node:node --from=prod-deps /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node package.json ./

USER node
EXPOSE 8080

# wget ships with busybox on alpine; no curl needed.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1

CMD ["node", "dist/server.js"]
