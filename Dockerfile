# One file, two images: `server` and `web` (see docker-compose.yml).
FROM node:24-alpine AS base
WORKDIR /app
# Dependencies first: this layer is reused until a package.json changes, so editing code
# doesn't mean reinstalling everything.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY tsconfig.base.json ./
COPY packages packages

FROM base AS server
COPY apps/server apps/server
WORKDIR /app/apps/server
USER node
# node directly, not npm: npm doesn't pass SIGTERM on, so shutdown would never be graceful.
CMD ["node", "--import", "tsx", "src/index.ts"]

FROM base AS web
ENV NEXT_TELEMETRY_DISABLED=1
COPY apps/web apps/web
WORKDIR /app/apps/web
RUN npx next build
USER node
CMD ["node", "/app/node_modules/next/dist/bin/next", "start", "--port", "3000"]
