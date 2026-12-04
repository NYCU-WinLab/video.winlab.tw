# syntax=docker/dockerfile:1
# better-sqlite3 is a native module: install with the node that runs it.
FROM node:24 AS build
COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN bun run build

FROM node:24-slim
# Baked in for the version corner; the commit comes from VIDEO_VERSION at
# run time, since merging only retags the image built on the pull request.
ARG BUILD_TIME BUILD_URL
ENV BUILD_TIME=$BUILD_TIME BUILD_URL=$BUILD_URL
# ffmpeg and ffprobe make the thumbnails.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0 \
    DATABASE_PATH=/data/app.db TZ=Asia/Taipei
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
