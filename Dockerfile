FROM node:26-alpine AS deps
WORKDIR /app
# pnpm switches itself to the version package.json's packageManager names.
RUN npm install --global pnpm
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
USER node
CMD ["node", "src/index.ts"]
