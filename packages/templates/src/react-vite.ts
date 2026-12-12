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

const files: Files = {
  "package.json": `${JSON.stringify(
    {
      name: "web",
      private: true,
      type: "module",
      scripts: { dev: "vite", build: "vite build" },
      dependencies: {
        ...Object.fromEntries(lookById(DEFAULT_LOOK).fonts.map((f) => [f.pkg, FONT_VERSION])),
        "lucide-react": "1.68.0",
        react: "^18.3.1",
        "react-dom": "^18.3.1",
      },
      devDependencies: {
        "@vitejs/plugin-react": "^4.3.4",
        autoprefixer: "^10.4.20",
        postcss: "^8.4.49",
        tailwindcss: "^3.4.17",
        typescript: "^5.6.3",
        vite: "^5.4.11",
      },
    },
    null,
    2,
  )}\n`,
  "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`,
  "vite.config.ts": `import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({ plugins: [react()] });
`,
  "postcss.config.js": "export default { plugins: { tailwindcss: {}, autoprefixer: {} } };\n",
  "tailwind.config.js": `/** @type {import('tailwindcss').Config} */
export default { content: ["./index.html", "./src/**/*.{ts,tsx}"], theme: { extend: {} }, plugins: [] };
`,
  "src/index.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
  "src/theme.css": themeCss(DEFAULT_LOOK),
  ...reactKit,
  "src/main.tsx": `${fontImports(DEFAULT_LOOK)}import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";
import "./theme.css";

createRoot(document.getElementById("root")!).render(<App />);
`,
  // Generated from the canvas routes. In preview there is no API yet, so it answers from memory.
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
  "src/App.tsx": `import { Card, CardContent, Page } from "./components/ui";

export function App() {
  return (
    <Page title="Your app" description="Ask the assistant for a screen, and it appears here.">
      <Card>
        <CardContent className="text-[var(--muted)]">Nothing here yet.</CardContent>
      </Card>
    </Page>
  );
}
`,
};

/** React + Vite + Tailwind, deployed as a static site. Previews without a Node runtime. */
export const reactVite: Template = {
  id: "react-vite",
  label: "React (Vite)",
  files,
  nodeProps: (path) => ({ path, build: { command: "npm run build", output: "dist" } }),
  preview: "bundler",
  kit: {
    theme: "src/theme.css",
    files: reactKit,
    guide: REACT_KIT_GUIDE,
    layout: REACT_LAYOUT,
    motion: motionPiece("src/theme.css"),
    data: REACT_DATA,
    entry: { file: "src/main.tsx", line: 'import "./theme.css";' },
    head: "index.html",
  },
  ai: {
    summary:
      "React 18 + Vite + Tailwind CSS 3, TypeScript. Entry is src/main.tsx, which renders <App /> from src/App.tsx.",
    rules: [
      "Use react, react-dom, lucide-react, Tailwind utility classes and the components in src/components/ui. Do not add npm packages.",
      "Build screens from the components in src/components/ui; change a component there only when the look itself must change.",
      "Keep src/App.tsx exporting a component named App.",
      ...DESIGN_RULES.map((r) => r.replace("the theme file", "src/theme.css")),
    ],
    apiClient: "src/api.ts",
    contract: "src/contract.ts",
    auth: "src/auth.ts",
    writable: ["src/"],
    // The sign-in module decides where tokens go, so like the API client it is the designer's, not the model's.
    locked: ["src/api.ts", "src/auth.ts", "src/contract.ts"],
    context: ["src/api.ts", "src/contract.ts", "src/theme.css", "src/App.tsx"],
  },
};

/** A small hand-written screen, used in tests as a stand-in for model output. */
export const ordersScreen: Files = {
  "src/App.tsx": `import { useEffect, useState } from "react";
import { api, type Order } from "./api";

export function App() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [item, setItem] = useState("");
  useEffect(() => {
    api.listOrders().then(setOrders);
  }, []);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item.trim()) return;
    await api.createOrder({ item, quantity: 1 });
    setItem("");
    setOrders(await api.listOrders());
  };
  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-2xl font-semibold" data-testid="title">Orders</h1>
      <form onSubmit={add} className="mt-4 flex gap-2">
        <input className="flex-1 rounded border border-slate-300 px-3 py-2" placeholder="New order item" value={item} onChange={(e) => setItem(e.target.value)} />
        <button className="rounded bg-orange-600 px-4 py-2 font-medium text-white">Add</button>
      </form>
      <ul className="mt-6 divide-y divide-slate-200 rounded border border-slate-200">
        {orders.map((o) => (
          <li key={o.orderId} className="flex justify-between px-4 py-3" data-testid="order">
            <span>{o.item}</span>
            <span className="text-slate-500">× {o.quantity}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
`,
};
