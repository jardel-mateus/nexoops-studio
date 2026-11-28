FROM node:22-bookworm-slim AS base
WORKDIR /app

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS build
COPY . ./
RUN npm run build
RUN npm prune --omit=dev && npm cache clean --force

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production
ARG NEXO_BUILD_VERSION=1.0.2
ARG NEXO_BUILD_COMMIT=unknown
ARG NEXO_BUILD_TIMESTAMP=unknown
ENV NEXO_BUILD_VERSION=${NEXO_BUILD_VERSION}
ENV NEXO_BUILD_COMMIT=${NEXO_BUILD_COMMIT}
ENV NEXO_BUILD_TIMESTAMP=${NEXO_BUILD_TIMESTAMP}
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
EXPOSE 3000
CMD ["npm", "run", "start", "--", "--hostname", "0.0.0.0", "--port", "3000"]
