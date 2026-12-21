import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";

const WORKSPACE = "/workspace";
const AGENT_PORT = 4320;
const DEV_PORT = 4321;
const proxyAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });

let devProcess = null;
let installProcess = null;
let bootSeq = 0;
let devStatus = "idle"; // idle | installing | starting | ready | failed
let lastError = "";
let lastPackageJson = "";
const logRing = []; // { seq: number, text: string, isError: boolean }
let logSeq = 0;
const ERROR_LINE_RE =
  /\b(error|exception|syntaxerror|typeerror|referenceerror|cannot find|failed to|enoent|err!)\b/i;

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

function pushLogs(chunk, fromStderr = false) {
  const clean = chunk.toString().replace(ANSI_RE, "").replace(/\r/g, "\n");
  for (const raw of clean.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const isError = fromStderr || ERROR_LINE_RE.test(line);
    logRing.push({ seq: ++logSeq, text: line.slice(0, 500), isError });
    if (logRing.length > 120) logRing.shift();
  }
}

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
    const next = String(content);
    try {
      // Skip writing identical files so we don't bump mtime on astro.config.mjs / package.json
      // and trigger an unnecessary dev-server restart on warm container resume.
      const prev = await readFile(target, "utf8");
      if (prev === next) continue;
    } catch {
      // File doesn't exist yet
    }
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, next, "utf8");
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

function runInstall() {
  return new Promise((resolve, reject) => {
    const child = spawn("bun", ["install", "--no-progress"], {
      cwd: WORKSPACE,
      env: {
        ...process.env,
        BUN_INSTALL_CACHE_DIR: process.env.BUN_INSTALL_CACHE_DIR || "/opt/bun-cache",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    installProcess = child;
    let outBuf = "";
    let errBuf = "";
    const timeout = setTimeout(() => {
      killChild(child);
      reject(new Error(`Dependency installation timed out after 60s. ${errBuf || outBuf}`.trim()));
    }, 60_000);
    // CRITICAL: drain both stdout and stderr so the 64 KiB OS pipe buffer never fills and deadlocks the child!
    // Note: bun install writes normal progress lines ("Resolving dependencies", "Saved lockfile") to stderr,
    // so only flag lines matching ERROR_LINE_RE as errors (avoiding false "Fix N errors" badges on healthy boots).
    child.stdout.on("data", (d) => {
      outBuf = (outBuf + d.toString()).slice(-2000);
      pushLogs(d, false);
    });
    child.stderr.on("data", (d) => {
      errBuf = (errBuf + d.toString()).slice(-4000);
      pushLogs(d, false);
    });
    child.on("error", (err) => {
      clearTimeout(timeout);
      if (installProcess === child) installProcess = null;
      reject(err);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timeout);
      if (installProcess === child) installProcess = null;
      if (code === 0) resolve();
      else {
        const reason = signal ? `signal ${signal}` : `code ${code}`;
        const err = new Error(errBuf || outBuf || `bun install exited with ${reason}`);
        err.code = code;
        err.signal = signal;
        reject(err);
      }
    });
  });
}

async function bootDevServer(packageJson) {
  // Warm reuse: if the same dependencies are already installed and the dev server is live,
  // keep it running so returning from Canvas -> Workbench is instant (<1s).
  if (
    devProcess &&
    !devProcess.killed &&
    devStatus === "ready" &&
    packageJson &&
    packageJson === lastPackageJson
  ) {
    return;
  }
  const seq = ++bootSeq;
  killDevProcess();
  lastError = "";
  try {
    if (packageJson && packageJson !== lastPackageJson) {
      devStatus = "installing";
      try {
        await runInstall();
      } catch (_firstErr) {
        if (seq !== bootSeq) return;
        await new Promise((r) => setTimeout(r, 1000));
        if (seq !== bootSeq) return;
        await runInstall();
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
          NODE_OPTIONS: "--max-old-space-size=768",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    devProcess = child;
    child.stdout.on("data", (chunk) => {
      pushLogs(chunk, false);
      const text = chunk.toString();
      if (text.includes("localhost") || text.includes(String(DEV_PORT)) || text.includes("ready")) {
        devStatus = "ready";
      }
    });
    child.stderr.on("data", (chunk) => {
      pushLogs(chunk, true);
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

function statusMessage(status, error) {
  if (status === "failed") {
    return `Preview failed to start: ${error || "check your package.json"}`;
  }
  if (status === "installing") {
    return "Installing dependencies in ephemeral preview container…";
  }
  return "Starting SSR dev server…";
}

function loadingHtml(status, error) {
  const initialMsg = statusMessage(status, error).replace(/</g, "&lt;");
  const failedAttr = status === "failed" ? "1" : "0";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111110;color:#e7e5e4;font:14px/1.5 system-ui,-apple-system,sans-serif}
.card{max-width:420px;padding:24px 28px;border:1px solid #292524;border-radius:12px;background:#1c1917;box-shadow:0 8px 30px rgba(0,0,0,.35)}
.row{display:flex;align-items:center;gap:12px;margin-bottom:8px}
.spin{width:16px;height:16px;border:2px solid #44403c;border-top-color:#f97316;border-radius:50%;animation:s .8s linear infinite;flex:none}
.spin.off{display:none}
@keyframes s{to{transform:rotate(360deg)}}
p{margin:0;color:#a8a29e;word-break:break-word}
p.err{color:#fca5a5}
</style></head><body><div class="card"><div class="row"><span id="sp" class="spin${status === "failed" ? " off" : ""}"></span><strong>Ezzo Preview Sandbox</strong></div><p id="msg" class="${status === "failed" ? "err" : ""}">${initialMsg}</p></div><script>
(function(){
  if (${failedAttr}) return;
  var msg=document.getElementById("msg"),sp=document.getElementById("sp");
  var timer=setInterval(async function(){
    try{
      var r=await fetch(location.href,{headers:{"x-ezzo-poll":"1"},cache:"no-store"});
      if(r.status!==202){clearInterval(timer);location.reload();return;}
      var d=await r.json();
      if(d.message)msg.textContent=d.message;
      if(d.status==="failed"){clearInterval(timer);sp.classList.add("off");msg.classList.add("err");}
    }catch(_e){}
  },2000);
})();
</script></body></html>`;
}

const server = http.createServer(async (req, res) => {
  const url = req.url || "/";

  // Internal control plane endpoints (never exposed directly to browser users)
  if (url === "/_ezzo/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, status: devStatus, error: lastError || undefined }));
    return;
  }

  if (url.startsWith("/_ezzo/logs") && req.method === "GET") {
    const parsed = new URL(url, "http://container");
    const since = Number(parsed.searchParams.get("since") ?? "0") || 0;
    const entries = logRing.filter((e) => e.seq > since);
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ status: devStatus, seq: logSeq, entries }));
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

  // Reverse-proxy all preview traffic to local dev server on DEV_PORT.
  // Use a bounded keep-alive agent + 1 quick retry when devStatus === "ready" so bursts of 30+
  // parallel Vite/Astro ESM module requests on 0.25 vCPU never trip ECONNRESET -> 202 HTML.
  const proxyAttempt = (attempt) => {
    const proxyReq = http.request(
      {
        agent: proxyAgent,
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
      if (devStatus === "ready" && attempt < 2 && (req.method === "GET" || req.method === "HEAD")) {
        setTimeout(() => proxyAttempt(attempt + 1), 150 * (attempt + 1));
        return;
      }
      if (req.headers["x-ezzo-poll"] === "1") {
        res.writeHead(202, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(
          JSON.stringify({
            status: devStatus,
            message: statusMessage(devStatus, lastError),
          }),
        );
        return;
      }
      // Never serve HTML loading page for JS/CSS subresource requests (avoids strict MIME errors)
      const dest = req.headers["sec-fetch-dest"];
      if (dest && dest !== "document" && dest !== "iframe") {
        res.writeHead(503, {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end("Preview dev server is starting");
        return;
      }
      res.writeHead(202, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      });
      res.end(loadingHtml(devStatus, lastError));
    });
    if (req.method === "GET" || req.method === "HEAD") {
      proxyReq.end();
    } else {
      req.pipe(proxyReq);
    }
  };
  proxyAttempt(0);
});

server.listen(AGENT_PORT, "0.0.0.0", () => {
  console.log(`[ezzo-sandbox] control agent listening on :${AGENT_PORT}`);
});
