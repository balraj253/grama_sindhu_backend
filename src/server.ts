import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { startLapseSweep } from "./lib/membership.js";

const app = createApp();

const server = app.listen(env.port, () => {
  console.log(`🚀 Grama Sindhu API listening on http://localhost:${env.port} (${env.nodeEnv})`);
  startLapseSweep();
});

const shutdown = (signal: string) => {
  console.log(`${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
