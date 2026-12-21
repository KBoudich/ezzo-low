# Ephemeral SSR Preview Sandbox for Ezzo Cloud (Astro, Next.js, Remix, SvelteKit)
# Zero cloud secrets ever enter this container; auto-sleeps after 3m idle and hard-expires at 20m.
FROM oven/bun:1-alpine AS bun-bin
FROM node:22-alpine

COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
RUN bun --version

WORKDIR /app
COPY agent.mjs /app/agent.mjs

# Pre-warm Bun's global package cache with Ezzo's starter template dependencies so cold boots
# install from local disk in ~1-2s with zero npm registry downloads.
ENV BUN_INSTALL_CACHE_DIR=/opt/bun-cache
RUN mkdir -p /workspace /opt/bun-cache /tmp/prewarm && \
    printf '%s\n' '{"name":"prewarm","private":true,"dependencies":{"astro":"^5.18.2","astro-sst":"^3.1.4","@tailwindcss/vite":"^4.1.0","next":"15.5.29","react":"^19.1.0","react-dom":"^19.1.0","lucide-react":"1.68.0","@fontsource-variable/urbanist":"5.3.0","@fontsource-variable/inter":"5.3.0","@fontsource-variable/plus-jakarta-sans":"5.3.0","@fontsource-variable/jetbrains-mono":"5.3.0","tailwindcss":"^4.1.0","postcss":"^8.4.49","autoprefixer":"^10.4.20","typescript":"^5.6.3"}}' > /tmp/prewarm/package.json && \
    cd /tmp/prewarm && bun install --no-save --no-progress && \
    rm -rf /tmp/prewarm && \
    chown -R node:node /workspace /app /opt/bun-cache

USER node

ENV NODE_ENV=development
ENV HOST=0.0.0.0
ENV PORT=4321
ENV NODE_OPTIONS="--max-old-space-size=768"

EXPOSE 4320
CMD ["node", "/app/agent.mjs"]
