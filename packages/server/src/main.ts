import { createServer } from "./app";
import { loadConfig } from "./config";

const config = loadConfig();
const { app, runs } = createServer(config);

const server = Bun.serve({
  // Loopback only: this server can run commands and use your AWS credentials.
  hostname: "127.0.0.1",
  port: config.port,
  fetch: app.fetch,
  // Log streams stay open while a deploy runs; the server sends keep-alives every 10 seconds.
  idleTimeout: 120,
});

console.log(`ezzo-low server: http://127.0.0.1:${server.port}  (data in ${config.homeDir})`);

function stop(): void {
  runs.shutdown();
  // Give child processes a moment to receive SIGINT before the server goes away.
  setTimeout(() => process.exit(0), 500);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
