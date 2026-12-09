import { NextResponse } from "next/server";
import { createClient } from "@/lib/db/server";
import { assistantConfig } from "@/lib/assistant/config";
import { israelDate, loadDirectory, privacyMapFor } from "@/lib/assistant/data";
import { resolveSources } from "@/lib/assistant/sources";
import {
  aliasKey,
  checkConversation,
  conversationToken,
  newConversation,
  sessionId,
  sourceKey,
  toolToken,
  type Conversation,
} from "@/lib/assistant/tokens";
import { requestAssistantReply, resetAssistantMemory } from "@/lib/n8n";

// A question to the AI assistant (PRD F16, ADR-39). n8n gets up to 60 seconds.
export const maxDuration = 90;

const MAX_QUESTION_LENGTH = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_STATUS = { quota: 429, timeout: 504, failed: 502 } as const;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// The address n8n calls the tools at; n8n checks it against its own allow-list
function appOrigin(request: Request) {
  try {
    return new URL(process.env.APP_URL ?? "").origin;
  } catch {
    return new URL(request.url).origin;
  }
}

export async function POST(request: Request) {
  const started = Date.now();
  const config = assistantConfig();
  if (config.state !== "ready") return json({ error: "not_found" }, 404);

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const uid = auth?.claims?.sub;
  if (!uid) return json({ error: "unauthorized" }, 401);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  if (!message) return json({ error: "empty" }, 400);
  if (message.length > MAX_QUESTION_LENGTH) return json({ error: "too_long" }, 400);
  const tenderId = typeof body?.tender_id === "string" && UUID.test(body.tender_id) ? body.tender_id : null;

  const target = { url: config.webhookUrl, secret: config.webhookSecret };
  const secret = config.tokenSecret;
  const now = Date.now();

  // The conversation must be this user's and still valid. An expired one is closed in n8n too.
  let conversation: Conversation;
  let expired = false;
  if (body?.conversation) {
    const check = checkConversation(secret, body.conversation, uid, now);
    if (check.ok) {
      conversation = check.conversation;
    } else {
      expired = true;
      if (check.reason === "expired") await resetAssistantMemory(target, sessionId(secret, check.conversation));
      conversation = newConversation(uid, now);
    }
  } else {
    conversation = newConversation(uid, now);
  }
  const sid = sessionId(secret, conversation);
  const nextToken = conversationToken(secret, conversation, now);

  // Names are read with the user's own client and replaced by aliases before anything leaves
  let map;
  try {
    map = privacyMapFor(aliasKey(secret, sid), await loadDirectory(supabase), config.blockedTerms);
  } catch {
    console.error("[assistant] chat: could not load the directory");
    return json({ error: "failed", conversation: nextToken, expired }, 500);
  }
  const tenderRef = tenderId ? map.tenderName(tenderId) : null;

  const result = await requestAssistantReply(target, {
    action: "chat",
    session_id: sid,
    message: map.scrub(message),
    context: { tender_ref: tenderRef },
    today: israelDate(new Date(now).toISOString())!,
    locale: "he",
    app_origin: appOrigin(request),
    tool_token: toolToken(secret, sid, now),
  });
  if (!result.ok) {
    console.log(`[assistant] chat: ${result.error} in ${Date.now() - started}ms`);
    return json({ error: result.error, conversation: nextToken, expired }, ERROR_STATUS[result.error]);
  }

  let sources: Awaited<ReturnType<typeof resolveSources>> = { sources: [], dropped: result.source_ids.length };
  try {
    sources = await resolveSources(supabase, sourceKey(secret, sid), result.source_ids);
  } catch {
    console.error("[assistant] chat: could not load sources");
  }
  console.log(
    `[assistant] chat: ok in ${Date.now() - started}ms (${sources.sources.length} sources, ${sources.dropped} dropped)`,
  );
  return json({ conversation: nextToken, expired, reply: map.restore(result.reply), sources: sources.sources });
}
