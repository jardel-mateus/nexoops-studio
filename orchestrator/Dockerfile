FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates ffmpeg && rm -rf /var/lib/apt/lists/*

COPY orchestrator/package.json orchestrator/package-lock.json ./
RUN npm ci
COPY orchestrator/ ./
COPY scripts/update/patch-baileys-app-state.mjs /tmp/patch-baileys-app-state.mjs
RUN node /tmp/patch-baileys-app-state.mjs && rm -f /tmp/patch-baileys-app-state.mjs
RUN npx prisma generate && npm run build
# The runtime image prunes devDependencies, so the TypeScript-only Prisma seed
# command cannot be invoked through `tsx` after the image is built. Bundle the
# seed once while the build tool is available and run the compiled artifact at
# container startup instead.
RUN npx esbuild prisma/seed.ts --platform=node --format=esm --bundle --external:@prisma/client --outfile=dist/prisma/seed.js
RUN npm prune --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates ffmpeg chromium && rm -rf /var/lib/apt/lists/*
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/src ./src
COPY --from=build /app/dist ./dist
COPY orchestrator/docker-entrypoint.sh ./docker-entrypoint.sh
RUN sed -i 's/\r$//' ./docker-entrypoint.sh && chmod 0555 ./docker-entrypoint.sh && mkdir -p /app/session-cache /app/logs
EXPOSE 3001
ENTRYPOINT ["/app/docker-entrypoint.sh"]
