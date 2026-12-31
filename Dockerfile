FROM node:26-bookworm-slim AS dependencies
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && npm install --global pnpm@12.31.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY frontend/package.json ./frontend/
COPY api/package.json ./api/
RUN pnpm install --frozen-lockfile

FROM dependencies AS api
WORKDIR /workspace/api
COPY api/prisma ./prisma
RUN pnpm exec prisma generate --schema prisma/schema.prisma
COPY api/ ./
RUN pnpm typecheck && pnpm lint && chown node node_modules
USER node
CMD ["node", "src/server.ts"]

FROM dependencies AS web-build
COPY frontend/ ./frontend/
RUN pnpm build

FROM nginx:alpine AS web
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /workspace/frontend/dist/ /usr/share/nginx/html/
