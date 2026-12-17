FROM oven/bun:1 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN NITRO_PRESET=bun bun run build

FROM oven/bun:1-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=build /app/.output ./.output
USER bun
# probe the rendered page, a static file stays 200 when SSR is broken
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s CMD bun -e "fetch('http://127.0.0.1:3000/',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
EXPOSE 3000
CMD ["bun", ".output/server/index.mjs"]
