# Everything in ONE image, for Render's free plan (one free web service, no private services):
# Caddy on $PORT in front, the API server on :4000 and Next.js on :3000 behind it.
# start.mjs runs all three and stops the container if any of them dies, so Render restarts it.
FROM node:24-alpine
COPY --from=caddy:2-alpine /usr/bin/caddy /usr/bin/caddy
WORKDIR /app
# Dependencies first: this layer is reused until a package.json changes.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/server apps/server
COPY apps/web apps/web
COPY infra/render infra/render
ENV NEXT_TELEMETRY_DISABLED=1
RUN cd apps/web && npx next build
USER node
# Caddy wants somewhere writable for its (unused) storage.
ENV XDG_DATA_HOME=/tmp XDG_CONFIG_HOME=/tmp
CMD ["node", "infra/render/start.mjs"]
