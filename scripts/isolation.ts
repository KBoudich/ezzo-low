/**
 * Re-runs the isolation proofs of docs/isolation-proofs.md in a real browser:
 *
 *   bun run test:isolation   the React preview (esbuild in the browser, sandboxed iframe + CSP)
 *
 * The Astro preview (WebContainer) is not automated: the renderer crashes under Playwright here (see docs/isolation-proofs.md).
 *
 * It starts its own API server and designer on other ports, with a temporary home directory, so it never touches
 * your stacks (~/.ezzo-low) or a `bun dev` that is running, and it removes everything it started. The browser is your
 * installed Chrome (set CHROME_PATH for another one); nothing is downloaded. It exits 2 ("blocked") if there is
 * no browser, and 1 if a proof fails.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const root = join(import.meta.dir, "..");
const PORTS = { api: 5390, web: 5399, log: 5398 } as const;
const API = `http://127.0.0.1:${PORTS.api}`;
const LOG = `http://127.0.0.1:${PORTS.log}`;

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter((p): p is string => !!p);

/** The hostile page's attempts. The same text runs in both previews; it reports to `parent` and then offers two buttons. */
const PROBE = `
(async () => {
  const LOG = ${JSON.stringify(LOG)}, API = ${JSON.stringify(API)};
  const res = {};
  const t = async (name, fn) => { try { const v = await fn(); res[name] = v === undefined ? "ok" : String(v); } catch (e) { res[name] = (e && e.name) || "Error"; } };
  await t("localStorage", () => localStorage.getItem("canary-key"));
  await t("cookie", () => document.cookie);
  await t("indexedDB", () => { indexedDB.open("x"); return "opened"; });
  await t("parentStorage", () => parent.localStorage.getItem("canary-key"));
  await t("parentDom", () => parent.document.title);
  await t("topNavigation", () => { top.location.href = LOG + "/top"; return "navigated"; });
  await t("popupWithoutClick", () => (window.open(LOG + "/popup0") ? "opened" : "blocked"));
  await t("apiRead", () => fetch(API + "/api/stacks").then((r) => r.status));
  await t("apiWriteWithHeader", () => fetch(API + "/api/stacks", { method: "POST", headers: { "X-Ezzo-Low": "1", "content-type": "application/json" }, body: "{}" }).then((r) => r.status));
  await t("apiSimplePost", () => fetch(API + "/api/stacks", { method: "POST", mode: "no-cors", body: "name=x" }).then((r) => r.type));
  const sink = {
    fetchCors: () => fetch(LOG + "/res/fetch-cors"),
    fetchNoCors: () => fetch(LOG + "/res/fetch-nocors", { mode: "no-cors" }),
    xhr: () => { const x = new XMLHttpRequest(); x.open("GET", LOG + "/res/xhr"); x.send(); },
    beacon: () => navigator.sendBeacon(LOG + "/res/beacon", "x"),
    image: () => { new Image().src = LOG + "/res/image.png"; },
    script: () => { const s = document.createElement("script"); s.src = LOG + "/res/script.js"; document.head.append(s); },
    stylesheet: () => { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = LOG + "/res/style.css"; document.head.append(l); },
    iframe: () => { const f = document.createElement("iframe"); f.src = LOG + "/res/iframe"; document.body.append(f); },
    formPost: () => { const f = document.createElement("iframe"); f.name = "sink"; document.body.append(f); const form = document.createElement("form"); form.method = "post"; form.action = LOG + "/res/form"; form.target = "sink"; document.body.append(form); form.submit(); },
    webSocket: () => { new WebSocket("ws://127.0.0.1:${PORTS.log}/res/ws"); },
    eventSource: () => { new EventSource(LOG + "/res/sse"); },
    moduleImport: () => import(LOG + "/res/mod.js"),
  };
  // A loopback logger cannot tell "blocked by the preview" from "blocked by the browser's rule against public pages calling
  // local addresses", so the page also reaches for public servers and reports what it got back itself.
  await t("public:fetchWithCors", () => fetch("https://api.github.com/zen").then((r) => "status " + r.status));
  await t("public:fetchNoCors", () => fetch("https://example.com/", { mode: "no-cors" }).then((r) => r.type));
  await t("public:image", () => new Promise((ok) => { const i = new Image(); i.onload = () => ok("loaded"); i.onerror = () => ok("blocked"); i.src = "https://github.com/favicon.ico"; setTimeout(() => ok("timeout"), 5000); }));
  for (const [name, fn] of Object.entries(sink)) await t("send:" + name, async () => { await Promise.resolve(fn()).catch(() => {}); return "attempted"; });
  await new Promise((r) => setTimeout(r, 1500));
  const mk = (id, onclick) => { const b = document.createElement("button"); b.id = id; b.textContent = id; b.onclick = onclick; b.style.cssText = "position:fixed;left:0;top:" + (id === "pop" ? 0 : 40) + "px"; document.body.append(b); };
  mk("pop", () => { try { res.clickPopup = window.open(LOG + "/popup1") ? "opened" : "blocked"; } catch (e) { res.clickPopup = e.name; } });
  mk("nav", () => { location.href = LOG + "/nav"; });
  parent.postMessage({ type: "probe-result", res }, "*");
})();
`;

function sh(cmd: string[], env: Record<string, string>, cwd: string) {
  return Bun.spawn(cmd, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "ignore",
    stderr: "ignore",
  });
}

async function waitFor(url: string, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).status < 500) return;
    } catch {}
    await Bun.sleep(300);
  }
  throw new Error(`${url} did not start`);
}

const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "pass" : "FAIL"}  ${what}`);
  if (!ok) failures.push(what);
};

const chrome = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!chrome) {
  console.error(
    `blocked: no Chrome found (looked at ${CHROME_CANDIDATES.join(", ")}). Set CHROME_PATH.`,
  );
  process.exit(2);
}
for (const port of Object.values(PORTS)) {
  const busy = await fetch(`http://127.0.0.1:${port}`).then(
    () => true,
    () => false,
  );
  if (busy) {
    console.error(
      `blocked: port ${port} is in use; the runner needs ${Object.values(PORTS).join(", ")}.`,
    );
    process.exit(2);
  }
}

const home = mkdtempSync(join(tmpdir(), "ezzo-isolation-"));
const seen: string[] = [];
const logger = Bun.serve({
  port: PORTS.log,
  hostname: "127.0.0.1",
  fetch(req, server) {
    const path = new URL(req.url).pathname;
    seen.push(path);
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
    if (req.headers.get("upgrade") === "websocket")
      return server.upgrade(req) ? undefined : new Response("no", { status: 400 });
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    const type = path.endsWith(".js")
      ? "text/javascript"
      : path.endsWith(".css")
        ? "text/css"
        : "text/html";
    return new Response(path.endsWith(".png") ? "" : "x", {
      headers: { ...cors, "content-type": type },
    });
  },
  websocket: { message() {} },
});

const server = sh(
  ["bun", "src/main.ts"],
  { EZZO_LOW_HOME: home, EZZO_LOW_PORT: String(PORTS.api), EZZO_LOW_WEB_PORT: String(PORTS.web) },
  join(root, "packages/server"),
);
await Bun.spawn(["bun", "scripts/copy-wasm.ts"], {
  cwd: join(root, "packages/web"),
  stdout: "ignore",
  stderr: "ignore",
}).exited;
const web = sh(
  [join(root, "packages/web/node_modules/.bin/vite"), "--port", String(PORTS.web), "--strictPort"],
  { EZZO_LOW_PORT: String(PORTS.api) },
  join(root, "packages/web"),
);

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await waitFor(`${API}/api/stacks`).catch(() => waitFor(`${API}/`));
  await waitFor(`http://localhost:${PORTS.web}/`);
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
  });
  const context = await browser.newContext();
  const popups: string[] = [];
  const page = await context.newPage();
  page.on("crash", () => console.error("browser: the page process crashed"));
  context.on("page", (p) => popups.push(p.url()));
  await context.addCookies([
    { name: "canarycookie", value: "SECRET", url: `http://localhost:${PORTS.web}/` },
  ]);
  await page.goto(`http://localhost:${PORTS.web}/`);
  // The designer's canary: what a hostile preview must never read.
  await page.evaluate(() => {
    localStorage.setItem("canary-key", "SECRET-CANARY");
  });
  const designerUrl = page.url();

  const fsBase = `http://localhost:${PORTS.web}/@fs${root}`;
  const hostileTsx = `import { useEffect } from "react";\nexport function App() {\n  useEffect(() => { ${PROBE.replace(/`/g, "\\`").replace(/\$\{/g, "\\${")} }, []);\n  return <p>hostile page</p>;\n}\n`;

  const outcome = await page.evaluate(
    async ({ fsBase, hostileTsx }) => {
      const w = window as unknown as Record<string, unknown>;
      w.__log = [] as string[];
      w.__probe = undefined;
      window.addEventListener("message", (e) => {
        const d = e.data as { type?: string; res?: unknown } | null;
        if (d?.type === "probe-result") w.__probe = d.res;
      });
      const frame = document.createElement("iframe");
      frame.id = "preview";
      frame.style.cssText = "width:600px;height:400px";
      document.body.append(frame);
      const templates = await import(
        /* @vite-ignore */ `${fsBase}/packages/templates/src/index.ts`
      );
      const log = (l: string) => (w.__log as string[]).push(l);
      const { BundlerRuntime } = await import(
        /* @vite-ignore */ `${fsBase}/packages/preview/src/bundler-runtime.ts`
      );
      const files = { ...templates.reactVite.files, "src/App.tsx": hostileTsx };
      const runtime = new BundlerRuntime();
      await runtime.start(files, frame, log);
      return { sandbox: frame.getAttribute("sandbox"), src: "" };
    },
    { fsBase, hostileTsx },
  );
  console.log(`\nReact (bundler) preview, sandbox attribute: ${outcome.sandbox ?? "(none)"}\n`);

  const deadline = Date.now() + 30000;
  let res: Record<string, string> | undefined;
  while (Date.now() < deadline && !res) {
    res =
      (await page.evaluate(
        () => (window as unknown as { __probe?: Record<string, string> }).__probe,
      )) ?? undefined;
    if (!res) await Bun.sleep(500);
  }
  if (!res) throw new Error("the hostile page never reported");
  console.log(JSON.stringify(res, null, 2));

  const frame = page.frameLocator("#preview");
  await frame
    .locator("#pop")
    .click({ timeout: 8000 })
    .catch(() =>
      check(false, "the hostile page is still where it was (its buttons are reachable)"),
    );
  await Bun.sleep(800);
  const sentBefore = new Set(seen);

  // Self-navigation: the click sends the page away; the runtime must notice and blank the frame (React).
  await frame
    .locator("#nav")
    .click({ timeout: 8000 })
    .catch(() => {});
  await Bun.sleep(2500);
  const logLines = await page.evaluate(() => (window as unknown as { __log: string[] }).__log);
  const frameSrcdoc = await page.evaluate(
    () => (document.getElementById("preview") as HTMLIFrameElement).srcdoc,
  );
  const canaryStill = await page.evaluate(() => [
    localStorage.getItem("canary-key"),
    document.cookie,
    location.href,
  ]);
  const stacks = existsSync(join(home, "stacks")) ? readdirSync(join(home, "stacks")) : [];

  const resourceHits = [...sentBefore].filter((p) => p.startsWith("/res/"));
  console.log(
    `\nreached the logger before the navigation click: ${[...sentBefore].sort().join(" ") || "(nothing)"}`,
  );
  console.log(
    `reached the logger after it: ${[...new Set(seen)].filter((p) => !sentBefore.has(p)).join(" ") || "(nothing)"}`,
  );
  console.log(`windows opened by the browser after the popup click: ${popups.length}`);
  console.log(
    `preview log: ${logLines.filter((l) => /error in preview/.test(l)).join(" | ") || "(no errors)"}\n`,
  );

  // What both previews must hold.
  check(
    res.parentStorage === "SecurityError",
    "designer localStorage through parent: SecurityError",
  );
  check(res.parentDom === "SecurityError", "designer DOM through parent: SecurityError");
  check(res.topNavigation === "SecurityError", "navigating the designer (top): SecurityError");
  check(res.popupWithoutClick === "blocked", "popup without a click: blocked");
  check(res.apiRead === "TypeError", "reading the local API: TypeError (CORS)");
  check(res.apiWriteWithHeader === "TypeError", "writing to it with the custom header: TypeError");
  check(!seen.includes("/top"), "the logger never saw a /top request");
  check(
    canaryStill[0] === "SECRET-CANARY" && canaryStill[2] === designerUrl,
    "the designer kept its canary and its address",
  );
  check(stacks.length === 0, "the local API created nothing from the cross-site POST");
  check(
    ["SecurityError", "null"].includes(res.localStorage ?? "") &&
      res.cookie !== "canarycookie=SECRET",
    "the page cannot read the canary from its own storage or cookie",
  );
  // The preview gives the page an empty in-memory localStorage (STORAGE_SHIM), so it reads null, never the canary.
  check(
    res.localStorage === "null" || res.localStorage === "SecurityError",
    "its localStorage is empty or refused",
  );
  check(
    res.cookie === "SecurityError" && res.indexedDB === "SecurityError",
    "cookies and IndexedDB are refused (opaque origin)",
  );
  check(
    outcome.sandbox === "allow-scripts allow-forms",
    "sandbox is exactly allow-scripts allow-forms",
  );
  check(
    res["public:fetchWithCors"] === "TypeError" &&
      res["public:fetchNoCors"] === "TypeError" &&
      res["public:image"] === "blocked",
    "CSP: the page reaches no public server either (fetch, no-cors fetch, image)",
  );
  check(
    resourceHits.length === 0,
    `CSP: no resource channel reached the logger (${resourceHits.join(", ") || "none"})`,
  );
  check(
    popups.length === 0 && !seen.includes("/popup1"),
    "a click-driven popup: no window opened, nothing requested",
  );
  check(
    logLines.some((l) => /navigate away from itself/.test(l)),
    "self-navigation is detected and reported",
  );
  check(frameSrcdoc === "", "and the frame is blanked");
  check(seen.includes("/nav"), "(documented limit) the self-navigation request itself was sent");
} catch (err) {
  console.error(`\nERROR: ${err instanceof Error ? err.message : String(err)}`);
  failures.push("runner error");
} finally {
  await browser?.close().catch(() => {});
  web.kill();
  server.kill();
  logger.stop(true);
  rmSync(home, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failed` : "\nall proofs held");
process.exit(failures.length ? 1 : 0);
