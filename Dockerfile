# Sembrel production image. One image runs either the web app or the GitHub worker; both share one SQLite volume.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
# Preserve the default database on existing /data volumes. SEMBREL_DB can override this path.
ENV NODE_ENV=production SEMA_DB=/data/sema.sqlite PORT=3000
# git is needed only for `sembrel init` on local checkouts (self-hosted local mode); hosted mode never reads server paths.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --home /app sema && mkdir -p /data && chown sema /data
WORKDIR /app
COPY --from=build --chown=sema /app/package.json /app/next.config.ts ./
COPY --from=build --chown=sema /app/node_modules ./node_modules
COPY --from=build --chown=sema /app/.next ./.next
COPY --from=build --chown=sema /app/core ./core
COPY --from=build --chown=sema /app/bin ./bin
COPY --from=build --chown=sema /app/public ./public
USER sema
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["npm", "run", "start:hosted"]
