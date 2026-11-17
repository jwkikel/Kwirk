# MegaFlair production image.
#
#   docker build -t megaflair .
#   docker run --rm --env-file .env.production megaflair node scripts/migrate.mjs   # apply migrations
#   docker run -d -p 3000:3000 --env-file .env.production megaflair                 # run the app
#
# Configuration is read from environment variables (see .env.example and README "Deploying").
# In production the app refuses to start with a missing or unsafe setting and says which.

FROM node:22-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS build
COPY . .
RUN npm run build
# Runtime needs only production dependencies (migrations use scripts/migrate.mjs, not drizzle-kit).
RUN npm prune --omit=dev

FROM base AS run
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/package.json /app/next.config.ts ./
COPY --from=build --chown=node:node /app/drizzle ./drizzle
COPY --from=build --chown=node:node /app/scripts ./scripts
# Local-disk image storage (IMAGE_STORAGE=local) writes here; mount a volume if you use it.
RUN mkdir -p /app/.data/images && chown -R node:node /app/.data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "start"]
