# ---- Dependencies (dev + prod, para o build TypeScript) ----
FROM node:20-alpine AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
# O contexto de build é ./backend (docker-compose.yml) — não há pnpm-lock.yaml
# aqui dentro (ele vive na raiz do monorepo), então instalamos a partir só do
# package.json deste pacote.
COPY package.json ./
RUN pnpm install --prod=false --ignore-scripts=false

# ---- Build ----
FROM deps AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

# ---- Runtime ----
FROM node:20-alpine AS runtime
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
COPY package.json ./
RUN pnpm install --prod --ignore-scripts=false && apk add --no-cache wget
COPY --from=build /app/dist ./dist
COPY templates ./templates

EXPOSE 3001
CMD ["node", "dist/index.js"]
