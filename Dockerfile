FROM --platform=$BUILDPLATFORM oven/bun:1.4.2-slim@sha256:cb3bbbb08e13a4a2ff400f24c7a2a1d5efa83f6ef8544d52d95a519631e2fc61 AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY client/package.json client/
COPY server/package.json server/
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.2-slim@sha256:cb3bbbb08e13a4a2ff400f24c7a2a1d5efa83f6ef8544d52d95a519631e2fc61
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app ./
COPY LICENSE NOTICE ./
COPY licenses licenses
COPY client/src client/src
COPY server/src server/src
COPY server/sql server/sql
COPY server/scripts server/scripts
USER bun
WORKDIR /app/server
EXPOSE 3951
CMD ["bun", "src/main.ts"]
