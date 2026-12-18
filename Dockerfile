FROM oven/bun:1.4.1 AS manifests
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/web/package.json apps/web/package.json
COPY apps/gateway/package.json apps/gateway/package.json
COPY packages/protocol/package.json packages/protocol/package.json

FROM manifests AS web
RUN bun install --frozen-lockfile
COPY apps/web apps/web
COPY packages/protocol packages/protocol
COPY tsconfig.json ./
RUN bun run build

FROM manifests AS runtime
RUN bun install --frozen-lockfile --production
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY apps/gateway/src apps/gateway/src
COPY apps/gateway/models apps/gateway/models
COPY packages/protocol/src packages/protocol/src
COPY --from=web /app/apps/web/dist /app/apps/web/dist
RUN mkdir -p /data && chown bun:bun /data
USER bun
ENV ASSISTANT_HOST=0.0.0.0 ASSISTANT_PORT=4174 ASSISTANT_DB=/data/assistant.sqlite
EXPOSE 4174
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s \
  CMD bun -e "const response = await fetch('http://127.0.0.1:' + process.env.ASSISTANT_PORT + '/readyz'); process.exit(response.ok ? 0 : 1)"
CMD ["bun", "apps/gateway/src/main.ts"]
