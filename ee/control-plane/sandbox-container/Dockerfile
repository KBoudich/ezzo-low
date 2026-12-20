# Ephemeral SSR Preview Sandbox for Ezzo Cloud (Astro, Next.js, Remix, SvelteKit)
# Zero cloud secrets ever enter this container; auto-sleeps after 3m idle and hard-expires at 20m.
FROM node:22-alpine

WORKDIR /app
COPY agent.mjs /app/agent.mjs

RUN mkdir -p /workspace && chown -R node:node /workspace /app
USER node

ENV NODE_ENV=development
ENV HOST=0.0.0.0
ENV PORT=4321
# Keep V8 heap and npm concurrency bounded for Cloudflare Containers basic (1 GiB RAM / 0.25 vCPU)
ENV NODE_OPTIONS="--max-old-space-size=512"
ENV npm_config_maxsockets=4
ENV npm_config_audit=false
ENV npm_config_fund=false
ENV npm_config_progress=false
ENV npm_config_update_notifier=false
ENV npm_config_prefer_offline=true
ENV npm_config_fetch_retries=3
ENV npm_config_fetch_retry_mintimeout=2000

EXPOSE 4320
CMD ["node", "/app/agent.mjs"]
