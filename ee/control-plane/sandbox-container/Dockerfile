# Ephemeral SSR Preview Sandbox for Ezzo Cloud (Astro, Next.js, Remix, SvelteKit)
# Zero cloud secrets ever enter this container; auto-sleeps after 3m idle and hard-expires at 20m.
FROM oven/bun:1-alpine AS bun-bin
FROM node:22-alpine

COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
RUN bun --version

WORKDIR /app
COPY agent.mjs /app/agent.mjs

RUN mkdir -p /workspace && chown -R node:node /workspace /app
USER node

ENV NODE_ENV=development
ENV HOST=0.0.0.0
ENV PORT=4321
ENV NODE_OPTIONS="--max-old-space-size=768"

EXPOSE 4320
CMD ["node", "/app/agent.mjs"]
