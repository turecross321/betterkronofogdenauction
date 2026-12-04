FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json vite.config.ts vite.server.config.ts ./
COPY src ./src
RUN NODE_OPTIONS=--max-old-space-size=512 npm run build && npm run build:server

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
RUN install -d -o node -g node -m 0700 /app/data
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node --from=build /app/dist-server ./dist-server
COPY --chown=node:node migrations ./migrations
USER node
RUN touch /app/data/.volume
EXPOSE 8787
CMD ["node", "dist-server/index.mjs"]
