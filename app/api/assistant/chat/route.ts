import { NextResponse } from "next/server";
import { createClient } from "@/lib/db/server";
import { assistantAppOrigin, assistantConfig } from "@/lib/assistant/config";
import { demoOnly, getTenderAnalysis, israelDate, loadDirectory, nearestSubmission, privacyMapFor } from "@/lib/assistant/data";
import { answerDirect, unknownAnswer } from "@/lib/assistant/direct";
import { followUpOf, NO_AI_REPLY, readFollowUp, routeQuestion } from "@/lib/assistant/intent";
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

// A question to the assistant (PRD F16, ADR-39, ADR-42, ADR-43). Operational questions are answered
// here from the database, with no model; with the AI path off, so are questions about the stored
// analysis (ADR-45). The rest go to n8n and the AI, which gets up to 60 seconds,
// but only when the AI path is switched on; otherwise they get a fixed reply and nothing leaves the app.
export const maxDuration = 90;

const MAX_QUESTION_LENGTH = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_STATUS = { quota: 429, timeout: 504, failed: 502 } as const;
const MAX_RECENT = 4;
const MAX_RECENT_LENGTH = 1500;

// Recent questions and direct answers that n8n has not seen, as the browser sent them
function readRecent(value: unknown): { q: string; a: string }[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((x): x is { q: string; a: string } => Boolean(x) && typeof x.q === "string" && typeof x.a === "string")
    .slice(-MAX_RECENT)
    .map((x) => ({ q: x.q.slice(0, MAX_QUESTION_LENGTH), a: x.a.slice(0, MAX_RECENT_LENGTH) }));
}

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// The address n8n calls the tools at; n8n checks it against its own allow-list (ADR-49)
const appOrigin = (request: Request) => assistantAppOrigin(process.env, request.url);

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

  const ai = config.ai;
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
      if (check.reason === "expired" && ai) {
        await resetAssistantMemory({ url: ai.webhookUrl, secret: ai.webhookSecret }, sessionId(secret, check.conversation));
      }
      conversation = newConversation(uid, now);
    }
  } else {
    conversation = newConversation(uid, now);
  }
  const sid = sessionId(secret, conversation);
  const nextToken = conversationToken(secret, conversation, now);

  // The names: all of them for the privacy layer; for answers only the tenders the assistant may
  // read (in dummy-data mode, the approved demo tenders, ADR-41)
  let all;
  try {
    all = await loadDirectory(supabase);
  } catch {
    console.error("[assistant] chat: could not load the directory");
    return json({ error: "failed", conversation: nextToken, expired }, 500);
  }
  const dir = demoOnly(all, config.demoFilter);
  const route = routeQuestion({
    question: message,
    tenders: dir.tenders,
    members: all.members,
    pageTenderId: tenderId,
    followUp: readFollowUp(body?.follow_up),
    aiEnabled: Boolean(ai),
  });

  // Operational questions and clarifications: answered here, without n8n or the model
  if (route.kind !== "ai") {
    try {
      const data = { tenders: dir.tenders, members: all.members };
      const answer =
        route.kind === "clarify"
          ? { reply: route.reply, sources: [] }
          : route.kind === "unknown"
            ? await unknownAnswer(supabase, data, route.tenderId, route.words)
            : await answerDirect(supabase, data, route.intent, now);
      const kind = route.kind === "direct" ? route.intent.kind : route.kind;
      console.log(`[assistant] chat: direct ${kind} in ${Date.now() - started}ms`);
      return json({
        conversation: nextToken,
        expired,
        reply: answer.reply,
        sources: answer.sources,
        mode: "direct",
        // A clarification keeps what was asked, so the answer to it continues the question
        follow_up: route.kind === "direct" ? followUpOf(route.intent) : route.kind === "clarify" ? (route.followUp ?? null) : null,
      });
    } catch {
      console.error("[assistant] chat: direct answer failed");
      return json({ error: "failed", conversation: nextToken, expired }, 500);
    }
  }

  // Without the AI path, a question the rules do not answer gets a fixed reply. Nothing is read
  // for it and nothing is sent anywhere.
  if (!ai) {
    console.log(`[assistant] chat: direct no-ai in ${Date.now() - started}ms`);
    return json({ conversation: nextToken, expired, reply: NO_AI_REPLY, sources: [], mode: "direct", follow_up: null });
  }

  // "The tender that is submitted first": the tender is picked here, in code, by the nearest
  // submission deadline from today among the active tenders, and its analysis is sent (ADR-49)
  let tenderIds = route.tenderIds;
  let nearestNote: string | null = null;
  if (route.nearest) {
    let nearest;
    try {
      nearest = await nearestSubmission(supabase, dir, now);
    } catch {
      console.error("[assistant] chat: could not load deadlines");
      return json({ error: "failed", conversation: nextToken, expired }, 500);
    }
    if (nearest.kind !== "found") {
      const names = nearest.kind === "tie" ? dir.tenders.filter((t) => nearest.tenderIds.includes(t.id)).map((t) => `• ${t.name}`) : [];
      const [y, m, d] = nearest.kind === "tie" ? nearest.date.split("-") : [];
      const reply =
        nearest.kind === "tie"
          ? `לכמה מכרזים פעילים יש מועד הגשה באותו יום (${d}/${m}/${y}). על איזה מהם לענות? אפשר לכתוב את השם.\n${names.join("\n")}`
          : "אין מכרז פעיל שמועד ההגשה שלו עוד לא עבר, ולכן אין מכרז שמוגש בקרוב.";
      console.log(`[assistant] chat: direct nearest-${nearest.kind} in ${Date.now() - started}ms`);
      return json({ conversation: nextToken, expired, reply, sources: [], mode: "direct", follow_up: null });
    }
    tenderIds = [nearest.tenderId];
    nearestNote = nearest.date;
  }

  // Questions for the AI. Names become aliases before anything leaves the app.
  const map = privacyMapFor(aliasKey(secret, sid), all, config.blockedTerms);
  const srcKey = sourceKey(secret, sid);
  const tenderRef = tenderId ? map.tenderName(tenderId) : null;
  let data: unknown[] | null = null;
  if (tenderIds) {
    try {
      data = await Promise.all(
        tenderIds.map(async (id) => ({
          ...(await getTenderAnalysis(supabase, dir, map, srcKey, { tender_name: map.tenderName(id) }, now)),
          ...(nearestNote
            ? { selected_because: `מועד ההגשה הקרוב ביותר מהיום מבין המכרזים הפעילים: ${nearestNote.split("-").reverse().join("/")}` }
            : {}),
        })),
      );
    } catch {
      console.error("[assistant] chat: could not load the analysis");
      return json({ error: "failed", conversation: nextToken, expired }, 500);
    }
  }
  const recent = readRecent(body?.recent)
    .map((x) => `שאלה: ${map.scrub(x.q)}\nתשובה: ${map.scrub(x.a)}`)
    .join("\n\n");
  const prepared = Date.now();

  const result = await requestAssistantReply({ url: ai.webhookUrl, secret: ai.webhookSecret }, {
    action: "chat",
    session_id: sid,
    message: map.scrub(message),
    context: { tender_ref: tenderRef },
    today: israelDate(new Date(now).toISOString())!,
    locale: "he",
    app_origin: appOrigin(request),
    tool_token: toolToken(secret, sid, now),
    data,
    recent,
  });
  const n8nMs = Date.now() - prepared;
  if (!result.ok) {
    console.log(`[assistant] chat: ai ${result.error} in ${Date.now() - started}ms (n8n ${n8nMs}ms)`);
    return json(
      {
        error: result.error,
        conversation: nextToken,
        expired,
        ...(result.retryAfter ? { retry_after: result.retryAfter } : {}),
        ...(result.daily ? { daily: true } : {}),
      },
      ERROR_STATUS[result.error],
    );
  }

  // The answer and its sources are about the same tenders: the tenders whose data was sent, or
  // else the tenders the answer names (ADR-49)
  const named = map.tendersInText(result.reply);
  const onlyTenders = tenderIds ? new Set(tenderIds) : named.size ? named : null;
  let sources: Awaited<ReturnType<typeof resolveSources>> = { sources: [], dropped: result.source_ids.length, otherTender: 0 };
  try {
    sources = await resolveSources(supabase, srcKey, result.source_ids, onlyTenders);
  } catch {
    console.error("[assistant] chat: could not load sources");
  }
  // Model calls: one per tool call, plus the answer
  const calls = result.toolCalls === null ? "?" : String(result.toolCalls + 1);
  console.log(
    `[assistant] chat: ai ok in ${Date.now() - started}ms (prep ${prepared - started}ms, n8n ${n8nMs}ms, ${data ? "data given" : "tools"}, model calls ${calls}, ${sources.sources.length} sources, ${sources.dropped} dropped, ${sources.otherTender} of another tender)`,
  );
  return json({ conversation: nextToken, expired, reply: map.restore(result.reply), sources: sources.sources, mode: "ai" });
}
