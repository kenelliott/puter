FROM node:26-bookworm-slim AS dependencies
WORKDIR /workspace
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && npm install --global pnpm@12.31.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY frontend/package.json ./frontend/
COPY api/package.json ./api/
RUN pnpm install --frozen-lockfile

FROM dependencies AS api
RUN apt-get update && apt-get install -y --no-install-recommends imagemagick && convert -list format | grep -q HEIC
WORKDIR /workspace/api
COPY frontend/public/products/ ./fixtures/
COPY agents/listing-drafter.md ./listing-drafter.md
COPY shared/ /workspace/shared/
COPY api/prisma ./prisma
RUN pnpm exec prisma generate --schema prisma/schema.prisma
COPY api/ ./
RUN pnpm typecheck && pnpm lint && chown node node_modules
USER node
CMD ["node", "src/server.ts"]

FROM dependencies AS web-build
COPY shared/ /workspace/shared/
COPY frontend/ ./frontend/
RUN pnpm build

# Only the disposable test image has a browser and compiled UI alongside the API.
FROM dependencies AS tests
RUN apt-get update && apt-get install -y --no-install-recommends chromium-headless-shell imagemagick
WORKDIR /workspace/api
COPY --from=api /workspace/api/ /workspace/api/
COPY --from=api /workspace/shared/ /workspace/shared/
COPY --from=web-build /workspace/frontend/dist/ /workspace/frontend/dist/
COPY frontend/tests/capture.browser.ts /workspace/frontend/tests/capture.browser.ts
RUN chown node node_modules
USER node

FROM nginx:alpine AS web
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /workspace/frontend/dist/ /usr/share/nginx/html/
