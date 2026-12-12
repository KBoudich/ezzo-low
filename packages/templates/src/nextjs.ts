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

/**
 * Next 15.5: the newest line SST's OpenNext build supports that develops with webpack (so the in-browser preview can
 * run it) and still takes React 18 or 19. The App Router needs React 19.
 */
const NEXT = "15.5.29";

const files: Files = {
  "package.json": `${JSON.stringify(
    {
      name: "web",
      private: true,
      scripts: { dev: "next dev", build: "next build" },
      dependencies: {
        ...Object.fromEntries(lookById(DEFAULT_LOOK).fonts.map((f) => [f.pkg, FONT_VERSION])),
        "lucide-react": "1.68.0",
        next: NEXT,
        react: "^19.1.0",
        "react-dom": "^19.1.0",
      },
      devDependencies: {
        "@types/node": "^20.17.0",
        "@types/react": "^19.1.0",
        "@types/react-dom": "^19.1.0",
        autoprefixer: "^10.4.20",
        postcss: "^8.4.49",
        tailwindcss: "^3.4.17",
        typescript: "^5.6.3",
      },
    },
    null,
    2,
  )}\n`,
  "next.config.mjs": `/** @type {import('next').NextConfig} */
const nextConfig = {};

export default nextConfig;
`,
  // The file Next itself keeps up to date, written out so a first build does not rewrite it.
  "tsconfig.json": `${JSON.stringify(
    {
      compilerOptions: {
        target: "ES2017",
        lib: ["dom", "dom.iterable", "esnext"],
        allowJs: true,
        skipLibCheck: true,
        strict: true,
        noEmit: true,
        esModuleInterop: true,
        module: "esnext",
        moduleResolution: "bundler",
        resolveJsonModule: true,
        isolatedModules: true,
        jsx: "preserve",
        incremental: true,
        plugins: [{ name: "next" }],
      },
      include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
      exclude: ["node_modules"],
    },
    null,
    2,
  )}\n`,
  "postcss.config.js": "module.exports = { plugins: { tailwindcss: {}, autoprefixer: {} } };\n",
  "tailwind.config.js": `/** @type {import('tailwindcss').Config} */
module.exports = { content: ["./src/**/*.{ts,tsx}"], theme: { extend: {} }, plugins: [] };
`,
  "src/app/globals.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
  "src/theme.css": themeCss(DEFAULT_LOOK),
  ...reactKit,
  "src/app/layout.tsx": `${fontImports(DEFAULT_LOOK)}import type { Metadata } from "next";
import "./globals.css";
import "../theme.css";

export const metadata: Metadata = { title: "Your app" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
`,
  "src/app/page.tsx": `import { Card, CardContent, Page } from "../components/ui";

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

const base = process.env.NEXT_PUBLIC_API_URL as string | undefined;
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

/** The kit guide names the React starter's App.tsx; here pages are files under src/app. */
const KIT_GUIDE = REACT_KIT_GUIDE.replace(
  'import from "./components/ui" in src/App.tsx',
  'import from "../components/ui" in the files under src/app (the components hold no state, so a server page can use them as they are)',
);

/**
 * Next.js 15 (App Router) deployed to AWS by SST's Nextjs component, which builds it with OpenNext. The app folder
 * is src/app. Needs a dev server to preview.
 */
export const nextjs: Template = {
  id: "nextjs",
  label: "Next.js",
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
    // layout.tsx loads the theme and holds the page's <html>.
    entry: { file: "src/app/layout.tsx", line: 'import "../theme.css";' },
    head: "src/app/layout.tsx",
  },
  ai: {
    summary:
      'Next.js 15 (App Router) with React 19, Tailwind CSS 3 and TypeScript, deployed with server rendering. Every folder in src/app with a page.tsx is a page (src/app/page.tsx is the home page); src/app/layout.tsx wraps them. Pages are server components unless a file starts with "use client".',
    rules: [
      "Add a page as src/app/<name>/page.tsx whose default export is the page component. Do not add a pages folder, and do not use the Pages Router.",
      'A file that uses state, an effect, an event handler (onClick, onChange, onSubmit) or the API client must start with "use client" on its first line. Put that part in a component under src/components, so a page that needs only markup stays a server component.',
      "Use react, next, lucide-react, Tailwind utility classes and the components in src/components/ui. Do not add npm packages.",
      "Build pages from the components in src/components/ui; change a component there only when the look itself must change.",
      'Link between pages with <Link href="/path"> from next/link. Change src/app/layout.tsx only for a layout shared by every page, such as a header; keep its default export and the imports at the top.',
      "Call the backend only through the API client in src/api.ts, and only from a client component, in an effect or an event handler. Do not call it from a server component, a route handler or a server action, and do not import src/auth.ts into a server component.",
      "Inside src/app only page.tsx, layout.tsx, loading.tsx and error.tsx files are routes, so put shared components in src/components.",
      ...DESIGN_RULES.map((r) => r.replace("the theme file", "src/theme.css")),
    ],
    apiClient: "src/api.ts",
    contract: "src/contract.ts",
    auth: "src/auth.ts",
    writable: ["src/", "public/"],
    // The generated files are the designer's, not the model's.
    locked: ["src/api.ts", "src/auth.ts", "src/contract.ts"],
    context: [
      "src/api.ts",
      "src/contract.ts",
      "src/theme.css",
      "src/app/layout.tsx",
      "src/app/page.tsx",
    ],
  },
};
