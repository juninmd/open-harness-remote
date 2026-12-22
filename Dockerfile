FROM oven/bun:1.4.5-alpine AS build

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run check && bun run build:web

# Production dependencies only, so vite, tailwind, typescript and the Tauri CLI
# stay in the build stage.
FROM oven/bun:1.4.5-alpine AS prod-deps
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-alpine
RUN apk add --no-cache ca-certificates curl util-linux \
    && curl -fsSL "https://dl.k8s.io/release/v1.36.4/bin/linux/amd64/kubectl" -o /usr/local/bin/kubectl \
    && chmod 0755 /usr/local/bin/kubectl
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/package.json /app/bun.lock /app/tsconfig.json ./
COPY --from=build /app/src ./src
COPY --from=build /app/migrations ./migrations
COPY --from=build /app/dist ./dist
COPY deploy/manager-entrypoint.sh /usr/local/bin/harness-entrypoint
RUN sed -i 's/\r$//' /usr/local/bin/harness-entrypoint \
    && chmod 0755 /usr/local/bin/harness-entrypoint
ENV NODE_ENV=production PORT=3000 HARNESS_BIND_ADDRESS=0.0.0.0
EXPOSE 3000
# The bun user of the base image; numeric so Kubernetes can enforce runAsNonRoot.
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/harness-entrypoint"]
