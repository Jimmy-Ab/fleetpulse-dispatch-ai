# Multi-stage Dockerfile for Google Cloud Run Always Free Tier (Node 20 Alpine)
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json packages/shared/tsconfig.build.json ./packages/shared/
COPY apps/api/package.json apps/api/tsconfig.json apps/api/tsconfig.build.json apps/api/nest-cli.json ./apps/api/

RUN npm ci --workspace=@fleetpulse/shared --workspace=@fleetpulse/api

COPY packages/shared/src ./packages/shared/src
COPY apps/api/src ./apps/api/src

RUN npm run build --workspace=@fleetpulse/shared && npm run build --workspace=@fleetpulse/api

FROM node:22-alpine AS runner

ENV NODE_ENV=production PORT=8080
WORKDIR /app

COPY package.json package-lock.json* ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/api/package.json ./apps/api/

RUN npm ci --omit=dev --workspace=@fleetpulse/shared --workspace=@fleetpulse/api && npm cache clean --force

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/api/dist ./apps/api/dist

USER node
EXPOSE 8080

CMD ["node", "apps/api/dist/main.js"]
