/**
 * Self-contained two-tab Chrome/Chromium E2E test for Ezzo Cloud (`bun run test:e2e:cloud`):
 * 1. Boots `@ezzo-low/server` (5190, `EZZO_LOW_WEB_PORT=5200`), local Cloud Control Plane (8787),
 *    and `ee/cloud-app` Vite (5200).
 * 2. Opens Alice (`?devUser=Alice`) and Bob (`?devUser=Bob`) side-by-side in headless Chrome.
 * 3. Verifies live presence avatars, real-time `0x02` anchored comments, real-time Draft RFCs,
 *    and Blocking Challenge -> `Quorum: Blocked` sync.
 * 4. Tears down all 3 dev servers cleanly in `finally`.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const root = join(import.meta.dir, "..");
const cloudAppDir = join(root, "ee/cloud-app");
const chromeCandidates = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter((p): p is string => Boolean(p));

const executablePath = chromeCandidates.find((p) => existsSync(p));
if (!executablePath) {
  throw new Error("Could not find Chrome/Chromium binary. Set CHROME_PATH to run test:e2e:cloud.");
}

async function waitForHealth(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const children = [
  Bun.spawn(["bun", "src/main.ts"], {
    cwd: join(root, "packages/server"),
    env: { ...process.env, EZZO_LOW_WEB_PORT: "5200" },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  }),
  Bun.spawn(["bun", "src/devServer.ts"], {
    cwd: join(root, "ee/control-plane"),
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  }),
  Bun.spawn([join(cloudAppDir, "node_modules/.bin/vite"), "--port", "5200", "--strictPort"], {
    cwd: cloudAppDir,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  }),
];

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;

try {
  await Promise.all([
    waitForHealth("http://127.0.0.1:5190/api/health"),
    waitForHealth("http://127.0.0.1:8787/rpc/health"),
    waitForHealth("http://localhost:5200/"),
  ]);

  browser = await chromium.launch({ executablePath, headless: true });
  const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const alice = await ctxA.newPage();
  const bob = await ctxB.newPage();

  const errors: string[] = [];
  alice.on("pageerror", (e) => errors.push(`Alice pageerror: ${e.message}`));
  bob.on("pageerror", (e) => errors.push(`Bob pageerror: ${e.message}`));

  const stacksRes = await fetch("http://127.0.0.1:5190/api/stacks");
  const { stacks } = (await stacksRes.json()) as { stacks: Array<{ id: string; name: string }> };
  let stackName: string;
  if (stacks.length === 0) {
    const createdRes = await fetch("http://127.0.0.1:5190/api/stacks", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ezzo-low": "1" },
      body: JSON.stringify({ name: "Collab E2E", starter: "orders" }),
    });
    const { stack } = (await createdRes.json()) as { stack: { name: string } };
    stackName = stack.name;
  } else {
    stackName = stacks[0]!.name;
  }

  await alice.goto("http://localhost:5200/?devUser=Alice", { waitUntil: "networkidle" });
  await bob.goto("http://localhost:5200/?devUser=Bob", { waitUntil: "networkidle" });

  await alice.locator(`text=${stackName}`).first().click();
  await bob.locator(`text=${stackName}`).first().click();

  await alice.waitForSelector(".ee-presence-bar button[title='Follow Bob']", { timeout: 10_000 });
  await bob.waitForSelector(".ee-presence-bar button[title='Follow Alice']", { timeout: 10_000 });

  await alice.locator("button[role='tab']:has-text('Team')").click();
  await bob.locator("button[role='tab']:has-text('Team')").click();

  const comment = `E2E comment ${Date.now()}`;
  await alice.locator(".ee-team-sidebar textarea").fill(comment);
  await alice.locator(".ee-team-sidebar button:has-text('Post comment')").click();
  await bob.waitForSelector(`.ee-team-sidebar:has-text("${comment}")`, { timeout: 10_000 });

  await alice.locator(".ee-team-sidebar button[role='tab']:has-text('RFCs')").click();
  await bob.locator(".ee-team-sidebar button[role='tab']:has-text('RFCs')").click();
  const rfcTitle = `E2E RFC ${Date.now()}`;
  await alice.locator(".ee-team-sidebar input[placeholder='New Stack RFC title…']").fill(rfcTitle);
  await alice.locator(".ee-team-sidebar button:has-text('Create Draft RFC')").click();
  await bob.waitForSelector(`.ee-team-sidebar:has-text("${rfcTitle}")`, { timeout: 10_000 });

  await bob.locator(".ee-team-sidebar button:has-text('Inspect & Vote')").last().click();
  await bob
    .locator(".ee-team-sidebar textarea[placeholder='Describe the architectural concern…']")
    .fill("E2E blocking check");
  await bob.locator(".ee-team-sidebar button:has-text('Submit Challenge')").click();

  await alice.locator(".ee-team-sidebar button:has-text('Inspect & Vote')").last().click();
  await alice.waitForSelector(".ee-team-sidebar:has-text('Quorum: Blocked')", { timeout: 10_000 });

  if (errors.length > 0) {
    throw new Error(`Browser page errors:\n${errors.join("\n")}`);
  }
  console.log("PASS: Two-tab Chrome E2E multiplayer suite passed with 0 page errors.");
} finally {
  if (browser) await browser.close();
  for (const child of children) child.kill("SIGINT");
}
