import type { Files } from "@ezzo-low/graph";
import {
  ASTRO_DATA_CSS,
  ASTRO_DATA_GUIDE,
  ASTRO_KIT_CSS,
  ASTRO_KIT_GUIDE,
  ASTRO_LAYOUT_CSS,
  ASTRO_LAYOUT_GUIDE,
} from "./astro-kit";
import {
  DEFAULT_LOOK,
  DESIGN_RULES,
  FONT_VERSION,
  fontImports,
  lookById,
  motionPiece,
  themeCss,
} from "./design";
import type { Template } from "./types";

const files: Files = {
  "package.json": `${JSON.stringify(
    {
      name: "web",
      private: true,
      type: "module",
      scripts: { dev: "astro dev", build: "astro build" },
      dependencies: {
        ...Object.fromEntries(lookById(DEFAULT_LOOK).fonts.map((f) => [f.pkg, FONT_VERSION])),
        "@tailwindcss/vite": "^4.1.0",
        astro: "^5.18.2",
        "astro-sst": "^3.1.4",
        tailwindcss: "^4.1.0",
      },
    },
    null,
    2,
  )}\n`,
  "astro.config.mjs": `import tailwindcss from "@tailwindcss/vite";
import aws from "astro-sst";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  adapter: aws(),
  vite: { plugins: [tailwindcss()] },
});
`,
  "tsconfig.json": `${JSON.stringify({ extends: "astro/tsconfigs/strict" }, null, 2)}\n`,
  "src/env.d.ts": `/// <reference types="astro/client" />
`,
  "src/styles/theme.css": themeCss(DEFAULT_LOOK),
  "src/styles/kit.css": ASTRO_KIT_CSS,
  "src/styles/global.css": `@import "tailwindcss";
/* Your own styles. Tailwind v4 utilities + CSS variables from theme.css + kit.css classes are all available. */
`,
  "src/layouts/Layout.astro": `---
${fontImports(DEFAULT_LOOK)}import "../styles/theme.css";
import "../styles/kit.css";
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
    <slot />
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

<Layout title="Your app">
  <div class="page">
    <header class="page-header">
      <div>
        <h1 class="page-title">Your app</h1>
        <p class="page-lead">Ask the assistant for a page, and it appears here.</p>
      </div>
    </header>
    <div class="empty">Nothing here yet.</div>
  </div>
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
  kit: {
    theme: "src/styles/theme.css",
    files: { "src/styles/kit.css": ASTRO_KIT_CSS },
    guide: ASTRO_KIT_GUIDE,
    layout: {
      file: "src/styles/kit.css",
      marker: ".split {",
      guide: ASTRO_LAYOUT_GUIDE,
      css: ASTRO_LAYOUT_CSS,
    },
    motion: motionPiece("src/styles/theme.css"),
    data: {
      file: "src/styles/kit.css",
      marker: ".stat-value {",
      guide: ASTRO_DATA_GUIDE,
      css: ASTRO_DATA_CSS,
    },
    entry: {
      file: "src/layouts/Layout.astro",
      line: 'import "../styles/theme.css";\nimport "../styles/kit.css";',
    },
    head: "src/layouts/Layout.astro",
  },
  ai: {
    summary:
      "Astro 5 with server rendering, TypeScript, and Tailwind CSS v4 (@tailwindcss/vite). Pages live in src/pages/*.astro, reusable components in src/components/*.astro, and src/layouts/Layout.astro loads src/styles/theme.css (the look's CSS variables), kit.css, and global.css (Tailwind v4).",
    rules: [
      "Write modular .astro components in src/components/ and compose them in src/pages/*.astro. Use Tailwind CSS v4 utilities paired with the Look's CSS variables (e.g. bg-[var(--surface)], text-[var(--ink)], border-[var(--line)], bg-[var(--accent)]) plus scoped <style> blocks when helpful.",
      "Every page must use the Layout component from src/layouts/Layout.astro.",
      "Use clean inline SVG icons (16-20px, stroke='currentColor', stroke-width='1.75') and rich client-side <script> interactivity (search, filter pills, sorting, modals/drawers, toast feedback).",
      ...DESIGN_RULES.map((r) => r.replace("the theme file", "src/styles/theme.css")),
    ],
    apiClient: "src/lib/api.ts",
    contract: "src/lib/contract.ts",
    auth: "src/lib/auth.ts",
    writable: ["src/", "public/"],
    // The sign-in module decides where tokens go, so like the API client it is the designer's, not the model's.
    locked: ["src/lib/api.ts", "src/lib/auth.ts", "src/lib/contract.ts", "src/env.d.ts"],
    context: [
      "src/lib/api.ts",
      "src/lib/contract.ts",
      "src/styles/theme.css",
      "src/pages/index.astro",
    ],
  },
};
