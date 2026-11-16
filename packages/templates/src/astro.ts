import type { Files } from "@ezzo-low/graph";
import type { Template } from "./types";

const files: Files = {
  "package.json": `${JSON.stringify(
    {
      name: "web",
      private: true,
      type: "module",
      scripts: { dev: "astro dev", build: "astro build" },
      dependencies: { astro: "^5.18.2", "astro-sst": "^3.1.4" },
    },
    null,
    2,
  )}\n`,
  "astro.config.mjs": `import aws from "astro-sst";
import { defineConfig } from "astro/config";

export default defineConfig({ output: "server", adapter: aws() });
`,
  "tsconfig.json": `${JSON.stringify({ extends: "astro/tsconfigs/strict" }, null, 2)}\n`,
  "src/env.d.ts": `/// <reference types="astro/client" />
`,
  "src/styles/global.css": `:root {
  font-family: system-ui, sans-serif;
  color: #1c1b18;
  background: #f6f5f1;
}
body {
  margin: 0;
}
main {
  max-width: 40rem;
  margin: 0 auto;
  padding: 2rem;
}
`,
  "src/layouts/Layout.astro": `---
import "../styles/global.css";

interface Props {
  title: string;
}
const { title } = Astro.props;
---

<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>{title}</title>
  </head>
  <body>
    <main>
      <slot />
    </main>
  </body>
</html>
`,
  // Generated from the canvas routes. With no API connected yet, it answers from memory.
  "src/lib/api.ts": `export type Order = { orderId: string; item: string; quantity: number };

const base = import.meta.env.PUBLIC_API_URL as string | undefined;
const mock: Order[] = [
  { orderId: "o-1001", item: "Espresso beans 1kg", quantity: 2 },
  { orderId: "o-1002", item: "Paper filters", quantity: 5 },
];

export const api = {
  /** GET /orders */
  async listOrders(): Promise<Order[]> {
    if (!base) return [...mock];
    return (await fetch(\`\${base}/orders\`)).json();
  },
  /** POST /orders */
  async createOrder(input: Omit<Order, "orderId">): Promise<Order> {
    if (!base) {
      const order = { orderId: \`o-\${1001 + mock.length}\`, ...input };
      mock.push(order);
      return order;
    }
    return (await fetch(\`\${base}/orders\`, { method: "POST", body: JSON.stringify(input) })).json();
  },
};
`,
  "src/pages/index.astro": `---
import Layout from "../layouts/Layout.astro";
---

<Layout title="App">
  <h1>Starter</h1>
  <p>Ask the assistant for a page.</p>
</Layout>
`,
};

/**
 * Astro with server rendering on AWS through the astro-sst adapter. Needs a dev server to preview.
 * Pinned to Astro 5: astro-sst 3.1.4 does not build with Astro 7 (it imports an export Astro 7 removed).
 */
export const astro: Template = {
  id: "astro",
  label: "Astro",
  files,
  nodeProps: (path) => ({ path }),
  preview: "node",
  ai: {
    summary:
      "Astro 5 with server rendering, TypeScript, plain CSS in src/styles/global.css. Pages are .astro files in src/pages; src/layouts/Layout.astro wraps them.",
    rules: [
      "Write .astro components and pages. Use plain HTML forms and server-side code in the frontmatter; do not add UI frameworks or npm packages.",
      "Every page must use the Layout component from src/layouts/Layout.astro.",
    ],
    apiClient: "src/lib/api.ts",
    writable: ["src/", "public/"],
    locked: ["src/lib/api.ts", "src/env.d.ts"],
    context: ["src/lib/api.ts", "src/layouts/Layout.astro", "src/pages/index.astro"],
  },
};
