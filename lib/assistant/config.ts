import "server-only";

// Feature flag and settings of the AI assistant (PRD F16, ADR-39, ADR-43). The assistant runs only
// when it is switched on, and in Production only with a second, explicit approval flag. Its AI path
// (n8n and the model) is a separate switch, off by default: without it the assistant answers only
// operational questions from the database, and nothing leaves the app. Everything is read from
// server environment variables (no NEXT_PUBLIC_ prefix).

const MIN_WEBHOOK_SECRET = 16;
const MIN_TOKEN_SECRET = 32;
const LOG_EVERY_MS = 60_000;

export type DemoFilter = { prefix: string; ids: string[] };
export type AiTarget = { webhookUrl: string; webhookSecret: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type AssistantConfig =
  | { state: "off" }
  | { state: "invalid"; reason: string }
  | {
      state: "ready";
      // The AI path, or null when it is off: then no question goes to n8n or to any model
      ai: AiTarget | null;
      tokenSecret: string;
      blockedTerms: string[];
      // Dummy-data mode: only the approved tender ids whose name also starts with the prefix reach
      // the tools (and so the model). Both are required on a Vercel Preview.
      demoFilter: DemoFilter | null;
    };

type Env = Record<string, string | undefined>;

export function readAssistantConfig(env: Env = process.env): AssistantConfig {
  if (env.ASSISTANT_ENABLED?.trim() !== "true") return { state: "off" };
  // Production needs its own approval, so copying the flag there by mistake does not switch it on.
  // Fails closed: a production build that is not on Vercel (no VERCEL_ENV) counts as Production too.
  // A Vercel Preview (VERCEL_ENV=preview) is not Production.
  const production = env.VERCEL_ENV === "production" || (!env.VERCEL_ENV && env.NODE_ENV === "production");
  if (production && env.ASSISTANT_PRODUCTION_APPROVED?.trim() !== "true") {
    return { state: "off" };
  }

  // The conversation token secret is needed in both modes (it ties a conversation to its user)
  const tokenSecret = env.ASSISTANT_TOKEN_SECRET?.trim() ?? "";
  if (tokenSecret.length < MIN_TOKEN_SECRET) {
    return { state: "invalid", reason: `ASSISTANT_TOKEN_SECRET must be at least ${MIN_TOKEN_SECRET} characters` };
  }

  // The AI path: its own switch, and in Production its own approval flag as well. When it is off,
  // the n8n settings are not read at all, so a leftover webhook URL cannot send anything.
  const aiOn =
    env.ASSISTANT_AI_ENABLED?.trim() === "true" &&
    (!production || env.ASSISTANT_AI_PRODUCTION_APPROVED?.trim() === "true");
  let ai: AiTarget | null = null;
  if (aiOn) {
    const rawUrl = env.N8N_ASSISTANT_WEBHOOK_URL?.trim() ?? "";
    if (!rawUrl) return { state: "invalid", reason: "N8N_ASSISTANT_WEBHOOK_URL is missing" };
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return { state: "invalid", reason: "N8N_ASSISTANT_WEBHOOK_URL is not a valid URL" };
    }
    const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(isLocal && url.protocol === "http:")) {
      return { state: "invalid", reason: "N8N_ASSISTANT_WEBHOOK_URL must use https" };
    }
    // The assistant's own n8n secret when set (Production: not shared with automations 1 and 2),
    // otherwise the shared one
    const ownSecret = env.N8N_ASSISTANT_SECRET?.trim() ?? "";
    const secretVar = ownSecret ? "N8N_ASSISTANT_SECRET" : "N8N_WEBHOOK_SECRET";
    const webhookSecret = ownSecret || (env.N8N_WEBHOOK_SECRET?.trim() ?? "");
    if (webhookSecret.length < MIN_WEBHOOK_SECRET) {
      return { state: "invalid", reason: `${secretVar} must be at least ${MIN_WEBHOOK_SECRET} characters` };
    }
    if (tokenSecret === webhookSecret) {
      return { state: "invalid", reason: `ASSISTANT_TOKEN_SECRET must differ from ${secretVar}` };
    }
    ai = { webhookUrl: url.toString(), webhookSecret };
  }

  const blockedTerms = (env.ASSISTANT_BLOCKED_TERMS ?? "")
    .split(";")
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const prefix = env.ASSISTANT_DEMO_TENDER_PREFIX?.trim() ?? "";
  const rawIds = env.ASSISTANT_DEMO_TENDER_IDS?.trim() ?? "";
  const ids = rawIds.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  let demoFilter: DemoFilter | null = null;
  if (prefix || rawIds) {
    // Half a filter is a mistake: both parts are needed, and every id must be a valid uuid
    if (prefix.length < 2) return { state: "invalid", reason: "ASSISTANT_DEMO_TENDER_PREFIX must be at least 2 characters" };
    if (!ids.length || !ids.every((id) => UUID.test(id))) {
      return { state: "invalid", reason: "ASSISTANT_DEMO_TENDER_IDS must list tender ids, separated by commas" };
    }
    demoFilter = { prefix, ids };
  }
  // Fails closed: a Preview without the demo filter would send every tender's data to the model
  if (env.VERCEL_ENV === "preview" && !demoFilter) {
    return { state: "invalid", reason: "ASSISTANT_DEMO_TENDER_PREFIX and ASSISTANT_DEMO_TENDER_IDS are required on a Preview" };
  }

  return { state: "ready", ai, tokenSecret, blockedTerms, demoFilter };
}

let lastLogged = 0;

// The config as the routes and the layout use it. A wrong setup behaves like "off" (nothing is shown
// and the routes answer 404), and is logged at most once a minute, without any values.
export function assistantConfig(): AssistantConfig {
  const config = readAssistantConfig();
  if (config.state === "invalid" && Date.now() - lastLogged > LOG_EVERY_MS) {
    lastLogged = Date.now();
    console.error(`[assistant] configuration error: ${config.reason}`);
  }
  return config;
}

// What the app shell shows: nothing, the assistant for operational questions only, or with the AI
export function assistantMode(): "off" | "direct" | "ai" {
  const config = assistantConfig();
  if (config.state !== "ready") return "off";
  return config.ai ? "ai" : "direct";
}

// The app address sent to n8n, which calls the tools there and checks it against its allow-list.
// ASSISTANT_APP_URL when set (ADR-49: Production, so that APP_URL and the password reset stay as
// they are), otherwise APP_URL, otherwise the address of the request.
export function assistantAppOrigin(env: Record<string, string | undefined>, requestUrl: string): string {
  for (const value of [env.ASSISTANT_APP_URL, env.APP_URL]) {
    try {
      if (value?.trim()) return new URL(value.trim()).origin;
    } catch {
      // not a valid address: try the next one
    }
  }
  return new URL(requestUrl).origin;
}
