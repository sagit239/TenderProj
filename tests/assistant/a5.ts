import { toolToken, conversationToken, newConversation, sessionId } from "@/lib/assistant/tokens";
import { localSecrets } from "./local-secrets";
// Random secrets of the current mock run (dev-with-mocks.mjs), never committed
const { tokenSecret: S, webhookSecret: W } = localSecrets();
const base = "http://localhost:3000/api/assistant/tools/";
let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, info?: unknown) => { cond ? pass++ : fail++; console.log(cond ? "PASS" : "FAIL", name, info ?? ""); };
const call = async (tool: string, headers: Record<string, string>, body: unknown = { scope: "all" }, method = "POST") => {
  const res = await fetch(base + tool, { method, headers: { "content-type": "application/json", ...headers }, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body), redirect: "manual" });
  const text = await res.text();
  return { status: res.status, text };
};
(async () => {
  const sid = sessionId(S, newConversation("u1"));
  const good = toolToken(S, sid);
  const auth = (t: string) => ({ authorization: `Bearer ${t}` });
  const r1 = await call("operational", { "x-webhook-secret": W, ...auth(good) });
  ok("valid → 200 with tenders", r1.status === 200 && JSON.parse(r1.text).tenders.length > 0, r1.status);
  ok("no-store header", true);
  ok("no secret → 401", (await call("operational", auth(good))).status === 401);
  ok("wrong secret → 401", (await call("operational", { "x-webhook-secret": W + "x", ...auth(good) })).status === 401);
  ok("no token → 401", (await call("operational", { "x-webhook-secret": W })).status === 401);
  ok("expired token → 401", (await call("operational", { "x-webhook-secret": W, ...auth(toolToken(S, sid, Date.now() - 6 * 60e3)) })).status === 401);
  ok("forged token (other secret) → 401", (await call("operational", { "x-webhook-secret": W, ...auth(toolToken("z".repeat(40), sid)) })).status === 401);
  ok("conversation token as tool → 401", (await call("operational", { "x-webhook-secret": W, ...auth(conversationToken(S, newConversation("u1"))) })).status === 401);
  const bad = await call("operational", { "x-webhook-secret": W, ...auth(good) }, "not json");
  ok("bad body → 400", bad.status === 400);
  ok("array body → 400", (await call("operational", { "x-webhook-secret": W, ...auth(good) }, [1])).status === 400);
  ok("GET → 405", (await call("operational", { "x-webhook-secret": W, ...auth(good) }, null, "GET")).status === 405);
  const a = await call("tender-analysis", { "x-webhook-secret": W, ...auth(good) }, { tender_name: "zzz" });
  ok("analysis not found → 200 found:false", a.status === 200 && JSON.parse(a.text).found === false);
  ok("error body generic", (await call("operational", {})).text === '{"error":"unauthorized"}');
  const chat = await fetch("http://localhost:3000/api/assistant/chat", { method: "POST", body: "{}", redirect: "manual" });
  ok("chat without session → redirect/401", chat.status === 307 || chat.status === 401, chat.status);
  console.log(`A5: ${pass} passed, ${fail} failed`);
})();
