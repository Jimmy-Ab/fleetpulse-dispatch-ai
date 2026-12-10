FROM node:20-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json packages/shared/tsconfig.build.json ./packages/shared/
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json apps/web/tsconfig.json apps/web/tsconfig.app.json apps/web/tsconfig.node.json apps/web/vite.config.ts apps/web/tailwind.config.ts apps/web/postcss.config.js ./apps/web/
RUN npm ci --workspace=@fleetpulse/shared --workspace=@fleetpulse/web

COPY packages/shared/src ./packages/shared/src
COPY apps/web/index.html ./apps/web/index.html
COPY apps/web/public ./apps/web/public
COPY apps/web/src ./apps/web/src
ARG VITE_API_BASE_URL=
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN npm run build --workspace=@fleetpulse/shared && npm run build --workspace=@fleetpulse/web

FROM nginx:1.27-alpine AS runner
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=4s --retries=8 CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
