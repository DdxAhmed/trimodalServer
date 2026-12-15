# syntax=docker/dockerfile:1
# Multi-stage, linux/amd64 and linux/arm64 (Jetson). better-sqlite3 and serialport ship
# prebuilt binaries for node 24 on glibc; the build tools below are only a fallback.

FROM node:24-bookworm-slim AS dashboard
WORKDIR /dash
COPY dashboard/package.json dashboard/package-lock.json ./
# --include=optional: vite/rolldown, lightningcss and tailwind ship their native binary as an optional
# per-platform package (linux-arm64-gnu on the Jetson). The vite --version check fails the build early if one is missing.
RUN npm ci --include=optional && npx --no-install vite --version
COPY dashboard/ ./
RUN npm run build

FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --include=optional
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HTTP_HOST=0.0.0.0 \
    HTTP_PORT=3000 \
    TCP_FANOUT_HOST=0.0.0.0 \
    DB_PATH=/app/data/trimodal.db \
    RECORDINGS_DIR=/app/data/recordings
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY public ./public
COPY --from=dashboard /dash/dist ./dashboard/dist
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 3000 7000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.HTTP_PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
