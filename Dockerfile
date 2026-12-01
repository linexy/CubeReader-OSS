ARG NODE_IMAGE=node:22-bookworm-slim@sha256:f32b81066cde10a75dbac96646099533316d94bac4150c55da1636e1f0ffdc46
FROM $NODE_IMAGE AS build
WORKDIR /app
ENV CI=true
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && corepack enable \
    && corepack prepare pnpm@11.0.9 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN pnpm install --frozen-lockfile
COPY tsconfig*.json ./
COPY apps ./apps
COPY packages ./packages
COPY vendor ./vendor
ARG BUILD_REVISION=local
RUN pnpm build \
    && pnpm --filter @cubereader/server deploy --prod --legacy /runtime

FROM $NODE_IMAGE AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends util-linux ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data \
    && chown 1000:1000 /data
WORKDIR /app
ARG BUILD_REVISION=local
LABEL org.opencontainers.image.revision=$BUILD_REVISION
ENV NODE_ENV=production PORT=8787 BIND_HOST=0.0.0.0 DATA_DIR=/data
COPY package.json ./
COPY --from=build /runtime/node_modules ./node_modules
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY vendor/foliate-js/LICENSE ./licenses/foliate-js-LICENSE
COPY vendor/foliate-js/UPSTREAM.md ./licenses/foliate-js-UPSTREAM.md
COPY vendor/fonts/noto-serif-sc/LICENSE ./licenses/noto-serif-sc-OFL.txt
COPY scripts/healthcheck.mjs ./scripts/healthcheck.mjs
COPY --chmod=755 deploy/docker-entrypoint.sh /usr/local/bin/cubereader-entrypoint
USER 1000:1000
EXPOSE 8787
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["node", "/app/scripts/healthcheck.mjs"]
ENTRYPOINT ["cubereader-entrypoint"]
CMD ["node", "/app/apps/server/dist/main.js"]
