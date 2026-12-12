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

const RR = "^7.18.7";

const files: Files = {
  "package.json": `${JSON.stringify(
    {
      name: "web",
      private: true,
      type: "module",
      scripts: { dev: "react-router dev", build: "react-router build" },
      dependencies: {
        ...Object.fromEntries(lookById(DEFAULT_LOOK).fonts.map((f) => [f.pkg, FONT_VERSION])),
        "@react-router/node": RR,
        isbot: "^5.1.0",
        "lucide-react": "1.68.0",
        react: "^18.3.1",
        "react-dom": "^18.3.1",
        "react-router": RR,
      },
      devDependencies: {
        "@react-router/dev": RR,
        "@react-router/fs-routes": RR,
        "@types/react": "^18.3.12",
        "@types/react-dom": "^18.3.1",
        autoprefixer: "^10.4.20",
        postcss: "^8.4.49",
        tailwindcss: "^3.4.17",
        typescript: "^5.6.3",
        vite: "^6.3.0",
      },
    },
    null,
    2,
  )}\n`,
  "vite.config.ts": `import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// lucide-react is bundled up front: when Vite finds it later it re-bundles mid-session, and the page can end
// up with two copies of React ("Cannot read properties of null (reading 'useContext')").
export default defineConfig({
  plugins: [reactRouter()],
  optimizeDeps: { include: ["lucide-react"] },
});
`,
  // The app folder is src, as in the React + Vite starter, so the design kit sits in the same place.
  "react-router.config.ts": `import type { Config } from "@react-router/dev/config";

export default { appDirectory: "src", ssr: true } satisfies Config;
`,
  "tsconfig.json": `${JSON.stringify(
    {
      include: ["src/**/*", "vite.config.ts", "react-router.config.ts", ".react-router/types/**/*"],
      compilerOptions: {
        lib: ["DOM", "DOM.Iterable", "ES2022"],
        types: ["vite/client"],
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "bundler",
        jsx: "react-jsx",
        rootDirs: [".", "./.react-router/types"],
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
  // Every file in src/routes is a page, so a new page needs no registration.
  "src/routes.ts": `import { flatRoutes } from "@react-router/fs-routes";

export default flatRoutes();
`,
  "src/root.tsx": `${fontImports(DEFAULT_LOOK)}import { Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";
import "./index.css";
import "./theme.css";

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function Root() {
  return <Outlet />;
}
`,
  "src/routes/_index.tsx": `import { Card, CardContent, Page } from "../components/ui";

export function meta() {
  return [{ title: "Your app" }];
}

export default function Home() {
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
 * React Router 7 (framework mode) with server rendering on AWS, which is what SST's React component
 * deploys. The app folder is src. Needs a dev server to preview.
 */
export const reactRouter: Template = {
  id: "react-router",
  label: "React Router",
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
    // root.tsx loads the theme and holds the page's <head>.
    entry: { file: "src/root.tsx", line: 'import "./theme.css";' },
    head: "src/root.tsx",
  },
  ai: {
    summary:
      "React Router 7 (framework mode) with server rendering, React 18, Tailwind CSS 3 and TypeScript. The app folder is src. Every file in src/routes is a page (_index.tsx is /, about.tsx is /about, orders.$id.tsx is /orders/:id). src/root.tsx is the HTML shell that loads the theme and styles. Data is fetched in the browser, from effects and event handlers.",
    rules: [
      "Add a page by adding a file in src/routes whose default export is the page component. Do not edit src/routes.ts; routes register themselves from the file names.",
      "Use react, react-dom, react-router, lucide-react, Tailwind utility classes and the components in src/components/ui. Do not add npm packages.",
      "Build pages from the components in src/components/ui; change a component there only when the look itself must change.",
      'Link between pages with <Link to="/path"> from react-router. Change src/root.tsx only for a layout shared by every page, such as a header; keep its Layout and default export.',
      "Call the backend only through the API client in src/api.ts, and only from an effect or an event handler, so it runs in the browser. Do not call it from a loader, an action or while rendering: the server and the browser would each keep their own copy of its data, and the sign-in functions in src/auth.ts need the browser.",
      "Every file in src/routes is a page, so put shared components in src/components, not in src/routes.",
      ...DESIGN_RULES.map((r) => r.replace("the theme file", "src/theme.css")),
    ],
    apiClient: "src/api.ts",
    contract: "src/contract.ts",
    auth: "src/auth.ts",
    writable: ["src/", "public/"],
    // The routes file and the generated files are the designer's, not the model's.
    locked: ["src/api.ts", "src/auth.ts", "src/contract.ts", "src/routes.ts"],
    context: [
      "src/api.ts",
      "src/contract.ts",
      "src/theme.css",
      "src/root.tsx",
      "src/routes/_index.tsx",
    ],
  },
};
