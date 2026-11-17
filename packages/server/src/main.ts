import { createServer } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const { app, runs, previews } = createServer(config);

const server = Bun.serve({
  // Loopback only: this server can run commands and use your AWS credentials.
  hostname: "127.0.0.1",
  port: config.port,
  fetch: app.fetch,
  // Log streams stay open while a deploy runs; the server sends keep-alives every 10 seconds.
  idleTimeout: 120,
});

console.log(`ezzo-low server: http://127.0.0.1:${server.port}  (data in ${config.homeDir})`);

// Remove cloud previews that have outlived their time limit. A failed sweep is logged and retried.
const SWEEP_MS = 10 * 60 * 1000;
const sweeper = setInterval(() => {
  previews.sweepExpired().catch((error) => console.error(`preview sweep: ${error}`));
}, SWEEP_MS);
sweeper.unref();

function stop(): void {
  clearInterval(sweeper);
  runs.shutdown();
  // Give child processes a moment to receive SIGINT before the server goes away.
  setTimeout(() => process.exit(0), 500);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
