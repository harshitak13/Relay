# The API server image for Render. Same steps as the `server` stage of the root Dockerfile:
# Render can't pick a stage from a multi-stage Dockerfile, so the server gets its own file.
# (The root Dockerfile's LAST stage is `web`, so the web service uses it unchanged.)
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/server apps/server
WORKDIR /app/apps/server
USER node
# node directly, not npm: npm doesn't pass SIGTERM on, so shutdown would never be graceful.
CMD ["node", "--import", "tsx", "src/index.ts"]
