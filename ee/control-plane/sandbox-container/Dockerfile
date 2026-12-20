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

EXPOSE 4320
CMD ["node", "/app/agent.mjs"]
