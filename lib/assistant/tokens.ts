import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

// Signed, short-lived tokens of the AI assistant (ADR-39). Nothing is stored: each token carries
// its own claims and an HMAC-SHA256 signature made with ASSISTANT_TOKEN_SECRET, which only the
// app knows. A "typ" claim keeps a conversation token from being used as a tool token, and back.

export const CONVERSATION_IDLE_MS = 30 * 60 * 1000;
export const CONVERSATION_MAX_MS = 4 * 60 * 60 * 1000;
export const TOOL_TOKEN_MS = 5 * 60 * 1000;

const mac = (key: string, data: string) => createHmac("sha256", key).update(data).digest("base64url");

function sign(secret: string, claims: object): string {
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${body}.${mac(secret, `token:${body}`)}`;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function open(secret: string, token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string" || token.length > 2000) return null;
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return null;
  if (!safeEqual(signature, mac(secret, `token:${body}`))) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ---- Conversation token (kept by the browser) ----

export type Conversation = { uid: string; cid: string; iat: number; last: number };

export function newConversation(uid: string, now = Date.now()): Conversation {
  return { uid, cid: randomUUID(), iat: now, last: now };
}

export function conversationToken(secret: string, c: Conversation, now = Date.now()): string {
  return sign(secret, { typ: "conv", uid: c.uid, cid: c.cid, iat: c.iat, last: now });
}

export type ConversationCheck =
  | { ok: true; conversation: Conversation }
  | { ok: false; reason: "invalid" | "other_user" }
  | { ok: false; reason: "expired"; conversation: Conversation };

export function checkConversation(secret: string, token: unknown, uid: string, now = Date.now()): ConversationCheck {
  const claims = open(secret, token);
  if (
    !claims ||
    claims.typ !== "conv" ||
    typeof claims.uid !== "string" ||
    typeof claims.cid !== "string" ||
    typeof claims.iat !== "number" ||
    typeof claims.last !== "number"
  ) {
    return { ok: false, reason: "invalid" };
  }
  if (claims.uid !== uid) return { ok: false, reason: "other_user" };
  const conversation = { uid: claims.uid, cid: claims.cid, iat: claims.iat, last: claims.last };
  if (now - conversation.last >= CONVERSATION_IDLE_MS || now - conversation.iat >= CONVERSATION_MAX_MS) {
    return { ok: false, reason: "expired", conversation };
  }
  return { ok: true, conversation };
}

// The memory key in n8n. Derived from the user and the conversation, and impossible to guess.
export function sessionId(secret: string, c: Pick<Conversation, "uid" | "cid">): string {
  return createHmac("sha256", secret).update(`session:${c.uid}:${c.cid}`).digest("hex").slice(0, 40);
}

// Per-conversation keys: aliases for names, and signatures of source ids
export const aliasKey = (secret: string, sid: string) => mac(secret, `alias:${sid}`);
export const sourceKey = (secret: string, sid: string) => mac(secret, `source:${sid}`);

// ---- Tool token (given to n8n for one question; used only by its HTTP nodes) ----

export function toolToken(secret: string, sid: string, now = Date.now()): string {
  return sign(secret, { typ: "tool", sid, scope: "read", exp: now + TOOL_TOKEN_MS });
}

// Returns the session id of a valid tool token, or null
export function checkToolToken(secret: string, token: unknown, now = Date.now()): string | null {
  const claims = open(secret, token);
  if (!claims || claims.typ !== "tool" || claims.scope !== "read") return null;
  if (typeof claims.sid !== "string" || typeof claims.exp !== "number" || now >= claims.exp) return null;
  return claims.sid;
}

// ---- Source ids ----
// A source id points to one source reference of one analysis item: kind letter, the item's UUID
// (22 base64url characters) and the reference index, signed with the conversation's source key.
// The model can only return ids that the tools handed out in the same conversation.

export type SourceKind = "requirement" | "deadline" | "task" | "issue";
const KIND_LETTERS: Record<SourceKind, string> = { requirement: "r", deadline: "d", task: "t", issue: "i" };
const LETTER_KINDS = Object.fromEntries(Object.entries(KIND_LETTERS).map(([k, l]) => [l, k])) as Record<
  string,
  SourceKind
>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCE_ID = /^([rdti])([A-Za-z0-9_-]{22})(\d{1,2})\.([A-Za-z0-9_-]{12})$/;

export type SourcePointer = { kind: SourceKind; itemId: string; ref: number };

export function sourceId(key: string, p: SourcePointer): string {
  if (!UUID.test(p.itemId)) throw new Error("source id needs a UUID");
  const id = Buffer.from(p.itemId.replace(/-/g, ""), "hex").toString("base64url");
  const body = `${KIND_LETTERS[p.kind]}${id}${p.ref}`;
  return `${body}.${mac(key, body).slice(0, 12)}`;
}

export function readSourceId(key: string, value: unknown): SourcePointer | null {
  if (typeof value !== "string") return null;
  const m = SOURCE_ID.exec(value.trim());
  if (!m) return null;
  const body = `${m[1]}${m[2]}${m[3]}`;
  if (!safeEqual(m[4], mac(key, body).slice(0, 12))) return null;
  const hex = Buffer.from(m[2], "base64url").toString("hex");
  if (hex.length !== 32) return null;
  const itemId = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return { kind: LETTER_KINDS[m[1]], itemId, ref: Number(m[3]) };
}
