import type { Files } from "@ezzo-low/graph";
import {
  DEFAULT_LOOK,
  DESIGN_RULES,
  FONT_VERSION,
  fontImports,
  lookById,
  motionPiece,
  themeCss,
} from "./design";
import { REACT_DATA, REACT_KIT_GUIDE, REACT_LAYOUT, reactKit } from "./react-kit";
import type { Template } from "./types";

/** TanStack Start needs Vite 8 (its peer range), and its router moves in step with it. */
const START = "^1.170.1";
const ROUTER = "^1.171.0";
/** Nitro 3 is still a release candidate; pinned exactly so a new candidate cannot change the build under us. */
const NITRO = "3.0.261211-rc";

const files: Files = {
  "package.json": `${JSON.stringify(
    {
      name: "web",
      private: true,
      type: "module",
      scripts: { dev: "vite dev", build: "vite build" },
      dependencies: {
        ...Object.fromEntries(lookById(DEFAULT_LOOK).fonts.map((f) => [f.pkg, FONT_VERSION])),
        "@tanstack/react-router": ROUTER,
        "@tanstack/react-start": START,
        "lucide-react": "1.68.0",
        react: "^19.2.1",
        "react-dom": "^19.2.1",
      },
      devDependencies: {
        "@types/react": "^19.2.7",
        "@types/react-dom": "^19.2.3",
        "@vitejs/plugin-react": "^6.0.1",
        autoprefixer: "^10.4.20",
        nitro: NITRO,
        postcss: "^8.4.49",
        tailwindcss: "^3.4.17",
        typescript: "^5.9.3",
        vite: "^8.0.14",
      },
    },
    null,
    2,
  )}\n`,
  // SST's TanStackStart component deploys Nitro's aws-lambda output and refuses any other preset.
  "vite.config.ts": `import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

// lucide-react is bundled up front: when Vite finds it later it re-bundles mid-session, and the page can end
// up with two copies of React ("Cannot read properties of null (reading 'useContext')").
export default defineConfig({
  plugins: [tanstackStart({ srcDirectory: "src" }), viteReact(), nitro()],
  nitro: { preset: "aws-lambda" },
  optimizeDeps: { include: ["lucide-react"] },
});
`,
  "tsconfig.json": `${JSON.stringify(
    {
      include: ["src/**/*", "vite.config.ts"],
      compilerOptions: {
        lib: ["DOM", "DOM.Iterable", "ES2022"],
        types: ["vite/client"],
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        isolatedModules: true,
        esModuleInterop: true,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
      },
    },
    null,
    2,
  )}\n`,
  "postcss.config.js": "export default { plugins: { tailwindcss: {}, autoprefixer: {} } };\n",
  "tailwind.config.js": `/** @type {import('tailwindcss').Config} */
export default { content: ["./src/**/*.{ts,tsx}"], theme: { extend: {} }, plugins: [] };
`,
  "src/index.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
  "src/theme.css": themeCss(DEFAULT_LOOK),
  ...reactKit,
  "src/router.tsx": `import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({ routeTree, scrollRestoration: true });
}
`,
  "src/routes/__root.tsx": `${fontImports(DEFAULT_LOOK)}import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import "../index.css";
import "../theme.css";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Your app" },
    ],
  }),
  shellComponent: RootDocument,
  component: Outlet,
});

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}
`,
  "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Card, CardContent, Page } from "../components/ui";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return (
    <Page title="Your app" description="Ask the assistant for a page, and it appears here.">
      <Card>
        <CardContent className="text-[var(--muted)]">Nothing here yet.</CardContent>
      </Card>
    </Page>
  );
}
`,
  // Generated from the canvas routes. With no API connected yet, it answers from memory.
  "src/api.ts": `export type Order = { orderId: string; item: string; quantity: number };

const base = import.meta.env.VITE_API_URL as string | undefined;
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
};

/** The kit guide names the React starter's App.tsx; here pages are route files. */
const KIT_GUIDE = REACT_KIT_GUIDE.replace(
  'import from "./components/ui" in src/App.tsx',
  'import from "../components/ui" in the files under src/routes',
);

/**
 * TanStack Start (React) with server rendering, deployed to AWS by SST's TanStackStart component through Nitro's
 * aws-lambda preset. The source folder is src; routes are files in src/routes, and the route tree
 * (src/routeTree.gen.ts) is written by the Start plugin when the dev server or the build runs. Needs a dev server to
 * preview.
 */
export const tanstackStart: Template = {
  id: "tanstack-start",
  label: "TanStack Start",
  files,
  nodeProps: (path) => ({ path }),
  preview: "node",
  kit: {
    theme: "src/theme.css",
    files: reactKit,
    guide: KIT_GUIDE,
    layout: REACT_LAYOUT,
    motion: motionPiece("src/theme.css"),
    data: REACT_DATA,
    // The root route loads the theme and holds the page's <head>.
    entry: { file: "src/routes/__root.tsx", line: 'import "../theme.css";' },
    head: "src/routes/__root.tsx",
  },
  ai: {
    summary:
      'TanStack Start with server rendering, React 19, Tailwind CSS 3 and TypeScript. Every file in src/routes is a page: it exports `Route = createFileRoute("<path>")({ component })`, where the path follows the file name (index.tsx is /, about.tsx is /about, orders.$id.tsx is /orders/$id). src/routes/__root.tsx is the HTML shell that loads the theme and styles. Data is fetched in the browser, from effects and event handlers.',
    rules: [
      'Add a page as a file in src/routes that exports `export const Route = createFileRoute("/path")({ component: PageName })`, with the path matching the file name and the component in the same file. Do not edit src/routeTree.gen.ts or src/router.tsx; the route tree is generated from the file names.',
      "Use react, @tanstack/react-router, lucide-react, Tailwind utility classes and the components in src/components/ui. Do not add npm packages.",
      "Build pages from the components in src/components/ui; change a component there only when the look itself must change.",
      'Link between pages with <Link to="/path"> from @tanstack/react-router. Change src/routes/__root.tsx only for a layout shared by every page, such as a header; keep its Route, its shell and the imports at the top.',
      "Call the backend only through the API client in src/api.ts, and only from an effect or an event handler, so it runs in the browser. Do not call it from a loader, a server function or while rendering: the server and the browser would each keep their own copy of its data, and the sign-in functions in src/auth.ts need the browser.",
      "Every file in src/routes is a page, so put shared components in src/components, not in src/routes.",
      ...DESIGN_RULES.map((r) => r.replace("the theme file", "src/theme.css")),
    ],
    apiClient: "src/api.ts",
    contract: "src/contract.ts",
    auth: "src/auth.ts",
    writable: ["src/", "public/"],
    // The route tree, the router and the generated files are the designer's, not the model's.
    locked: [
      "src/api.ts",
      "src/auth.ts",
      "src/contract.ts",
      "src/routeTree.gen.ts",
      "src/router.tsx",
    ],
    context: [
      "src/api.ts",
      "src/contract.ts",
      "src/theme.css",
      "src/routes/__root.tsx",
      "src/routes/index.tsx",
    ],
  },
};
