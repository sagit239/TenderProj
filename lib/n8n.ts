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
  // Optional (ADR-44): null when the tender has no number. tender_id stays the key.
  tender_number: string | null;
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

const EXPORT_URL_VAR = "N8N_EXPORT_WEBHOOK_URL";
const EXPORT_TIMEOUT_MS = 60_000;

// Whether the Drive export option should be shown: hidden only when it is not set up at all
export function isDriveExportSetUp(): boolean {
  return webhookConfig(EXPORT_URL_VAR).state !== "off";
}

export type DriveExportResult =
  | { ok: true; document_url: string; folder_url: string; document_id: string | null }
  | { ok: false; error: "not_configured" | "config" | "timeout" | "failed" };

// Links in the answer must be https links to Google, so the page never opens anything else
function googleUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (host === "google.com" || host.endsWith(".google.com"))
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

// Automation 2 (Tender Summary Export to Google Drive). Every call creates a new Google Docs
// document, so nothing is retried automatically: after a timeout the document may still be created.
export async function requestDriveExport(payload: { tender_id: string }): Promise<DriveExportResult> {
  const tender = payload.tender_id;
  const config = webhookConfig(EXPORT_URL_VAR);
  if (config.state === "off") return { ok: false, error: "not_configured" };
  if (config.state === "invalid") {
    console.error(`[n8n] drive export: configuration error: ${config.reason}`);
    return { ok: false, error: "config" };
  }
  let res: Response;
  try {
    res = await postJson(config.url, config.secret, payload, EXPORT_TIMEOUT_MS);
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown error";
    console.error(`[n8n] drive export: request failed: ${reason} (tender ${tender})`);
    return { ok: false, error: reason === "TimeoutError" ? "timeout" : "failed" };
  }
  if (!res.ok) {
    console.error(`[n8n] drive export: webhook answered ${res.status} (tender ${tender})`);
    return { ok: false, error: "failed" };
  }
  const body: unknown = await res.json().catch(() => null);
  const data = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const documentUrl = googleUrl(data.document_url);
  const folderUrl = googleUrl(data.folder_url);
  if (data.success !== true || !documentUrl || !folderUrl) {
    const message = typeof data.message === "string" ? data.message.slice(0, 200) : "no message";
    console.error(`[n8n] drive export: unexpected answer (success=${String(data.success)}, ${message}) (tender ${tender})`);
    return { ok: false, error: "failed" };
  }
  return {
    ok: true,
    document_url: documentUrl,
    folder_url: folderUrl,
    document_id: typeof data.document_id === "string" ? data.document_id : null,
  };
}

// ---- AI assistant (Tender Manager AI Assistant, ADR-39) ----
// The URL and secret come from the assistant config (lib/assistant/config.ts). No retry: the
// user sees the error and can try again. Only codes and durations are logged, never content.

const ASSISTANT_TIMEOUT_MS = 60_000;
const ASSISTANT_RESET_TIMEOUT_MS = 10_000;
const MAX_REPLY_LENGTH = 8000;
const MAX_SOURCE_IDS = 20;

export type AssistantTarget = { url: string; secret: string };

export type AssistantChatRequest = {
  action: "chat";
  session_id: string;
  message: string;
  context: { tender_ref: string | null };
  today: string;
  locale: "he";
  app_origin: string;
  tool_token: string;
  // The analysis of the tenders the question is about, already with aliases (ADR-42): with it the
  // model answers in one call, without the tools. null: the model uses the tools.
  data: unknown[] | null;
  // Recent questions and answers that the app answered itself, with aliases, so the AI knows them
  recent: string;
};

export type AssistantReply =
  | { ok: true; reply: string; source_ids: string[]; toolCalls: number | null }
  // retryAfter: seconds until the AI service accepts questions again, when it said so.
  // daily: the daily quota is used up (not the per-minute one).
  | { ok: false; error: "quota" | "timeout" | "failed"; retryAfter?: number; daily?: boolean };

export async function requestAssistantReply(
  target: AssistantTarget,
  body: AssistantChatRequest,
): Promise<AssistantReply> {
  let res: Response;
  try {
    res = await postJson(target.url, target.secret, body, ASSISTANT_TIMEOUT_MS);
  } catch (err) {
    const reason = err instanceof Error ? err.name : "unknown error";
    console.error(`[n8n] assistant: request failed: ${reason}`);
    return { ok: false, error: reason === "TimeoutError" ? "timeout" : "failed" };
  }
  const parsed: unknown = await res.json().catch(() => null);
  // "Respond to Webhook" may answer with a one-item list
  const raw = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
  const data = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (res.status === 429 || data.error_code === "quota") {
    const retryAfter = Number(data.retry_after);
    const daily = data.quota_scope === "day";
    console.error(`[n8n] assistant: usage limit (${res.status}${daily ? ", daily" : ""})`);
    return {
      ok: false,
      error: "quota",
      ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfter: Math.min(Math.ceil(retryAfter), 86_400) } : {}),
      ...(daily ? { daily } : {}),
    };
  }
  if (!res.ok) {
    console.error(`[n8n] assistant: webhook answered ${res.status}`);
    return { ok: false, error: "failed" };
  }
  if (data.success !== true || typeof data.reply !== "string" || !data.reply.trim()) {
    const code = typeof data.error_code === "string" ? data.error_code.slice(0, 40) : "no error code";
    console.error(`[n8n] assistant: unexpected answer (success=${String(data.success)}, ${code})`);
    return { ok: false, error: "failed" };
  }
  const ids = Array.isArray(data.source_ids)
    ? data.source_ids.filter((x): x is string => typeof x === "string").slice(0, MAX_SOURCE_IDS)
    : [];
  const toolCalls = Number.isInteger(data.tool_calls) ? (data.tool_calls as number) : null;
  return { ok: true, reply: data.reply.trim().slice(0, MAX_REPLY_LENGTH), source_ids: ids, toolCalls };
}

// Deletes the memory of one conversation in n8n. Never throws; a failure is only logged.
export async function resetAssistantMemory(target: AssistantTarget, sessionId: string): Promise<boolean> {
  try {
    const res = await postJson(target.url, target.secret, { action: "reset", session_id: sessionId }, ASSISTANT_RESET_TIMEOUT_MS);
    if (!res.ok) console.error(`[n8n] assistant: reset answered ${res.status}`);
    return res.ok;
  } catch (err) {
    console.error(`[n8n] assistant: reset failed: ${err instanceof Error ? err.name : "unknown error"}`);
    return false;
  }
}
