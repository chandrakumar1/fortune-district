# S31 — the game server (apps/server) as a container, for Fly.io or Railway (docs/DEPLOY.md).
# Node 24 runs the TypeScript sources directly (type stripping) — there is no build step for the server.
FROM node:24-slim

WORKDIR /app
ENV NODE_ENV=production

# Every workspace manifest (npm ci needs the whole workspace map), but only the server's sources and the packages it
# imports (engine-v2, protocol, simulator → engine). The client and hotseat sources never enter the image.
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/client/package.json apps/client/package.json
COPY apps/hotseat/package.json apps/hotseat/package.json
COPY packages ./packages
COPY apps/server ./apps/server

# A server-only install (runtime dependencies only): the server's own packages and the workspace packages it declares
# (S32: protocol is declared since then — before, only a whole-workspace install linked it).
RUN npm ci --omit=dev --workspace @fortune-district/server --no-audit --no-fund \
 && npm cache clean --force

# PORT is the host's (Fly: set in fly.toml; Railway: injected). ALLOWED_ORIGINS must be set — the server refuses to
# start in production without it.
EXPOSE 8080
ENV PORT=8080
USER node
CMD ["node", "--no-warnings", "apps/server/src/index.ts"]
