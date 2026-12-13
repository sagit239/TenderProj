// Starts the two n8n mocks and the app with fresh random test secrets, against the Development
// database from .env. Nothing is sent to a real n8n or to an AI model.
// The secrets are written to tests/assistant/.local/secrets.json (git-ignored), so the test
// scripts can sign tokens. They change on every run.
//
// Usage (from the project folder):
//   node tests/assistant/dev-with-mocks.mjs                      next dev on port 3000, assistant on
//   node tests/assistant/dev-with-mocks.mjs --prod-check         next start on port 3001 as Vercel
//                                                                Production: the assistant must stay blocked
//   node tests/assistant/dev-with-mocks.mjs --prod-check --no-vercel-env
//                                                                the same without VERCEL_ENV (fails closed)
//   node tests/assistant/dev-with-mocks.mjs --no-ai              the assistant with its AI path off (ADR-43):
//                                                                the assistant mock is not started at all
//   node tests/assistant/dev-with-mocks.mjs --prod-check --approved --no-ai
//                                                                as Production with the assistant approved,
//                                                                operational questions only
// --prod-check needs "npm run build" first.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const local = path.join(here, ".local");
fs.mkdirSync(local, { recursive: true });

const secrets = { webhookSecret: randomBytes(24).toString("hex"), tokenSecret: randomBytes(32).toString("hex") };
fs.writeFileSync(path.join(local, "secrets.json"), JSON.stringify(secrets));

const prodCheck = process.argv.includes("--prod-check");
const noAi = process.argv.includes("--no-ai");
const port = prodCheck ? 3001 : 3000;
const children = [];
const start = (cmd, args, env, shell = false) => {
  const child = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: "inherit", shell });
  children.push(child);
  return child;
};

// Without the AI path nothing may call n8n, so its mock does not even run
if (!noAi) start(process.execPath, [path.join(here, "mock-assistant.mjs")], { MOCK_SECRET: secrets.webhookSecret });
start(process.execPath, [path.join(here, "mock-automations.mjs")], { MOCK_SECRET: secrets.webhookSecret });

// Values already in the environment win over .env in Next.js, so these replace any real
// n8n addresses from .env for this run
const env = {
  ASSISTANT_ENABLED: "true",
  ASSISTANT_AI_ENABLED: noAi ? "false" : "true",
  ...(process.argv.includes("--approved") ? { ASSISTANT_PRODUCTION_APPROVED: "true" } : {}),
  N8N_ASSISTANT_WEBHOOK_URL: "http://localhost:4102/assistant",
  N8N_WEBHOOK_SECRET: secrets.webhookSecret,
  ASSISTANT_TOKEN_SECRET: secrets.tokenSecret,
  ASSISTANT_BLOCKED_TERMS: "Acme;גזית",
  N8N_STATUS_WEBHOOK_URL: "http://localhost:4101/status",
  N8N_STATUS_HISTORY_WEBHOOK_URL: "http://localhost:4101/status-history",
  N8N_EXPORT_WEBHOOK_URL: "http://localhost:4101/export",
  APP_URL: `http://localhost:${port}`,
  ...(prodCheck && !process.argv.includes("--no-vercel-env") ? { VERCEL_ENV: "production" } : {}),
};
const app = start("npx", ["next", prodCheck ? "start" : "dev", "-p", String(port)], env, true);

const stop = () => {
  for (const child of children) child.kill();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
app.on("exit", stop);
