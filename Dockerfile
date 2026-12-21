# MAILbutSMART – Webmail im ITbutSMART-Design
FROM node:22-bookworm-slim AS deps
WORKDIR /app
# Build tools only in case better-sqlite3 has no prebuilt package for this platform
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim
# Version aus dem Git-Tag (Release-Workflow), sonst die aus package.json
ARG APP_VERSION
LABEL org.opencontainers.image.title="MAILbutSMART" \
      org.opencontainers.image.description="Webmail im ITbutSMART-Design (IMAP, SMTP, CalDAV)" \
      org.opencontainers.image.source="https://github.com/skydog288/MAILbutSMART" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${APP_VERSION}"
ENV NODE_ENV=production DATA_DIR=/data PORT=8080 TZ=Europe/Berlin APP_VERSION=${APP_VERSION}
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends tzdata tini && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chown node:node /data
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY public ./public
USER node
VOLUME /data
EXPOSE 8080 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "src/server.js"]
