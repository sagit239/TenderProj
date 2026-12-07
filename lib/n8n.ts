import "server-only";

// Server-side calls to the n8n automations. The webhook URLs and the shared secret live
// only in server environment variables (no NEXT_PUBLIC_ prefix), never in the browser.

const SECRET_HEADER = "X-Webhook-Secret";
const MIN_SECRET_LENGTH = 16;
const STATUS_TIMEOUT_MS = 10_000;
const WEBHOOK_URL_VARS = ["N8N_STATUS_WEBHOOK_URL", "N8N_EXPORT_WEBHOOK_URL"];

type WebhookConfig =
  | { state: "off" }
  | { state: "invalid"; reason: string }
  | { state: "ready"; url: string; secret: string };

// "off": the integration is not set up at all (no URL), so nothing is sent and nothing is logged.
// "invalid": set up only partly or wrongly; nothing is sent and a configuration error is logged.
function webhookConfig(urlVar: string): WebhookConfig {
  const rawUrl = process.env[urlVar]?.trim() ?? "";
  const secret = process.env.N8N_WEBHOOK_SECRET?.trim() ?? "";
  if (!rawUrl) {
    // A secret with no webhook URL at all means a half-done setup; a secret used only
    // by the other automation just means this one is not set up.
    const anyUrl = WEBHOOK_URL_VARS.some((name) => process.env[name]?.trim());
    return secret && !anyUrl
      ? { state: "invalid", reason: `N8N_WEBHOOK_SECRET is set but ${urlVar} is missing` }
      : { state: "off" };
  }
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { state: "invalid", reason: `${urlVar} is not a valid URL` };
  }
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(isLocal && url.protocol === "http:")) {
    return { state: "invalid", reason: `${urlVar} must use https` };
  }
  if (!secret) return { state: "invalid", reason: `${urlVar} is set but N8N_WEBHOOK_SECRET is missing` };
  if (secret.length < MIN_SECRET_LENGTH) {
    return { state: "invalid", reason: `N8N_WEBHOOK_SECRET must be at least ${MIN_SECRET_LENGTH} characters` };
  }
  return { state: "ready", url: url.toString(), secret };
}

async function postJson(url: string, secret: string, body: unknown, timeoutMs: number) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", [SECRET_HEADER]: secret },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
}

export type StatusChangeEvent = {
  tender_id: string;
  tender_name: string;
  old_status: string;
  new_status: string;
  changed_by: string;
  changed_at: string;
};

// Automation 1 (Tender Status History Logger). Never throws: a failure is only logged,
// so the status history in n8n may be partial if n8n is down (accepted for now).
export async function sendStatusChangeEvent(event: StatusChangeEvent): Promise<void> {
  const config = webhookConfig("N8N_STATUS_WEBHOOK_URL");
  if (config.state === "off") return;
  if (config.state === "invalid") {
    console.error(`[n8n] status history: configuration error: ${config.reason}`);
    return;
  }
  try {
    const res = await postJson(config.url, config.secret, event, STATUS_TIMEOUT_MS);
    if (!res.ok) {
      console.error(`[n8n] status history: webhook answered ${res.status} (tender ${event.tender_id})`);
    }
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown error";
    console.error(`[n8n] status history: request failed: ${reason} (tender ${event.tender_id})`);
  }
}
