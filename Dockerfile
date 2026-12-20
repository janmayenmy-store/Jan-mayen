# JAN MAYEN ERP: one build, two runtime images.
#   target "app": the web application (Next.js standalone server), the background worker and the
#                 migration/seed/admin/verify commands. Runs as the unprivileged "node" user.
#   target "ops": PostgreSQL 16 client tools plus Node, for encrypted backups and restore drills.
# See docs/operations/deployment.md.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG PG_IMAGE=postgres:16-bookworm

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# The build needs no secrets: configuration is read at run time.
RUN npm run build && rm -f .next/standalone/.env .next/standalone/.env.*

FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM ${NODE_IMAGE} AS app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
# The worker and the scripts import their packages at run time, so install the full production set; the
# standalone server's traced files sit alongside.
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node drizzle ./drizzle
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]

FROM ${PG_IMAGE} AS ops
# Node comes from the official image built on the same Debian release.
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle
COPY scripts/ops ./scripts/ops
COPY scripts/db ./scripts/db
COPY package.json ./
# The backup schedule uses local time: fail the build if the image has no timezone data.
RUN test -e /usr/share/zoneinfo/Asia/Kuala_Lumpur \
 && mkdir -p /backups && chown postgres:postgres /backups && chmod 700 /backups
ENV NODE_ENV=production BACKUP_DIR=/backups TZ=Asia/Kuala_Lumpur
USER postgres
ENTRYPOINT []
CMD ["bash", "scripts/ops/backup-loop.sh"]
