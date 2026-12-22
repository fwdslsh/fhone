FROM oven/bun:1.4.1 AS manifests
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/web/package.json packages/web/package.json
COPY packages/gateway/package.json packages/gateway/package.json
COPY packages/protocol/package.json packages/protocol/package.json

FROM manifests AS web
RUN bun install --frozen-lockfile
COPY packages/web packages/web
COPY packages/protocol packages/protocol
COPY tsconfig.json ./
RUN bun run build

FROM manifests AS runtime
RUN bun install --frozen-lockfile --production
RUN apt-get update && apt-get install --no-install-recommends -y bzip2 && rm -rf /var/lib/apt/lists/*
COPY LICENSE ./
COPY docs/licenses.md docs/licenses.md
COPY packages/gateway/src packages/gateway/src
COPY packages/gateway/models packages/gateway/models
COPY packages/protocol/src packages/protocol/src
COPY --from=web /app/packages/web/dist /app/packages/web/dist
RUN mkdir -p /data && chown bun:bun /data
USER bun
ENV ASSISTANT_HOST=0.0.0.0 ASSISTANT_PORT=4174 ASSISTANT_DB=/data/assistant.sqlite
EXPOSE 4174
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s \
  CMD bun -e "const response = await fetch('http://127.0.0.1:' + process.env.ASSISTANT_PORT + '/readyz'); process.exit(response.ok ? 0 : 1)"
CMD ["bun", "packages/gateway/src/main.ts"]
