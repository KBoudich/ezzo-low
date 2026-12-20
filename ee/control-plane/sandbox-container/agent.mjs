import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";

const WORKSPACE = "/workspace";
const AGENT_PORT = 4320;
const DEV_PORT = 4321;

let devProcess = null;
let installProcess = null;
let bootSeq = 0;
let devStatus = "idle"; // idle | installing | starting | ready | failed
let lastError = "";
let lastPackageJson = "";

function safePath(relPath) {
  const normalized = String(relPath ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "");
  if (!normalized || normalized.includes("..")) {
    throw new Error(`Invalid path: ${relPath}`);
  }
  const full = path.resolve(WORKSPACE, normalized);
  if (!full.startsWith(`${WORKSPACE}/`) && full !== WORKSPACE) {
    throw new Error(`Path escapes workspace: ${relPath}`);
  }
  return full;
}

async function writeFiles(files) {
  for (const [rel, content] of Object.entries(files ?? {})) {
    const target = safePath(rel);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, String(content), "utf8");
  }
}

async function removeFiles(removed) {
  for (const rel of removed ?? []) {
    const target = safePath(rel);
    await rm(target, { force: true });
  }
}

function killChild(child) {
  if (child && !child.killed) {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

function killDevProcess() {
  killChild(installProcess);
  installProcess = null;
  killChild(devProcess);
  devProcess = null;
}

function runInstall(maxSockets) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npm",
      [
        "install",
        "--no-audit",
        "--no-fund",
        "--prefer-offline",
        "--progress=false",
        `--maxsockets=${maxSockets}`,
      ],
      {
        cwd: WORKSPACE,
        env: {
          ...process.env,
          NODE_OPTIONS: "--max-old-space-size=512",
          npm_config_maxsockets: String(maxSockets),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    installProcess = child;
    let errBuf = "";
    child.stderr.on("data", (d) => {
      errBuf = (errBuf + d.toString()).slice(-4000);
    });
    child.on("error", (err) => {
      if (installProcess === child) installProcess = null;
      reject(err);
    });
    child.on("close", (code, signal) => {
      if (installProcess === child) installProcess = null;
      if (code === 0) resolve();
      else {
        const reason = signal ? `signal ${signal}` : `code ${code}`;
        const err = new Error(errBuf || `npm exited with ${reason}`);
        err.code = code;
        err.signal = signal;
        reject(err);
      }
    });
  });
}

async function bootDevServer(packageJson) {
  const seq = ++bootSeq;
  killDevProcess();
  lastError = "";
  try {
    if (packageJson && packageJson !== lastPackageJson) {
      devStatus = "installing";
      try {
        await runInstall(4);
      } catch (firstErr) {
        if (seq !== bootSeq) return;
        // Retry once with lower concurrency if cold-boot npm hit a transient signal/OOM or registry hiccup
        await new Promise((r) => setTimeout(r, 1500));
        if (seq !== bootSeq) return;
        await runInstall(2);
      }
      if (seq !== bootSeq) return;
      lastPackageJson = packageJson;
    }
    if (seq !== bootSeq) return;
    devStatus = "starting";
    const child = spawn(
      "npm",
      ["run", "dev", "--", "--host", "0.0.0.0", "--port", String(DEV_PORT)],
      {
        cwd: WORKSPACE,
        env: {
          ...process.env,
          PORT: String(DEV_PORT),
          HOST: "0.0.0.0",
          NODE_OPTIONS: "--max-old-space-size=512",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    devProcess = child;
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      if (text.includes("localhost") || text.includes(String(DEV_PORT)) || text.includes("ready")) {
        devStatus = "ready";
      }
    });
    child.stderr.on("data", (chunk) => {
      lastError = (lastError + chunk.toString()).slice(-2000);
    });
    child.on("exit", (code) => {
      if (devProcess === child) {
        devProcess = null;
        if (code && code !== 0) devStatus = "failed";
      }
    });
  } catch (err) {
    if (seq !== bootSeq) return;
    devStatus = "failed";
    lastError = err instanceof Error ? err.message : String(err);
  }
}

async function readJsonBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 10 * 1024 * 1024) throw new Error("Payload too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function loadingHtml(status, error) {
  const msg =
    status === "failed"
      ? `Preview failed to start: ${error || "check your package.json"}`
      : status === "installing"
        ? "Installing dependencies in ephemeral preview container…"
        : "Starting SSR dev server…";
  const refresh = status === "failed" ? "" : '<meta http-equiv="refresh" content="2">';
  return `<!doctype html><html><head><meta charset="utf-8">${refresh}<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111110;color:#e7e5e4;font:14px/1.5 system-ui,sans-serif}div{max-width:420px;padding:24px;border:1px solid #292524;border-radius:10px;background:#1c1917}code{color:#fb923c}</style></head><body><div><strong>Ezzo Preview Sandbox</strong><p>${msg.replace(/</g, "&lt;")}</p></div></body></html>`;
}

const server = http.createServer(async (req, res) => {
  const url = req.url || "/";

  // Internal control plane endpoints (never exposed directly to browser users)
  if (url === "/_ezzo/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, status: devStatus, error: lastError || undefined }));
    return;
  }

  if (url === "/_ezzo/start" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      await writeFiles(body.files);
      void bootDevServer(body.files?.["package.json"] ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, status: devStatus }));
    } catch (err) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  if (url === "/_ezzo/files" && req.method === "PATCH") {
    try {
      const body = await readJsonBody(req);
      await writeFiles(body.changed);
      await removeFiles(body.removed);
      if (body.changed?.["package.json"] && body.changed["package.json"] !== lastPackageJson) {
        void bootDevServer(body.changed["package.json"]);
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  // Reverse-proxy all preview traffic to local dev server on DEV_PORT
  const proxyReq = http.request(
    {
      hostname: "127.0.0.1",
      port: DEV_PORT,
      path: url,
      method: req.method,
      headers: { ...req.headers, host: `localhost:${DEV_PORT}` },
    },
    (proxyRes) => {
      devStatus = "ready";
      res.writeHead(proxyRes.statusCode || 200, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on("error", () => {
    res.writeHead(202, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(loadingHtml(devStatus, lastError));
  });
  req.pipe(proxyReq);
});

server.listen(AGENT_PORT, "0.0.0.0", () => {
  console.log(`[ezzo-sandbox] control agent listening on :${AGENT_PORT}`);
});
