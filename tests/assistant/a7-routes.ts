// Hits every assistant route on a running server; expects all 404 (blocked) or all non-404 (open)
import { toolToken, sessionId, newConversation, conversationToken } from "@/lib/assistant/tokens";
const [base, expect] = [process.argv[2], process.argv[3]];
import { localSecrets } from "./local-secrets";
const { tokenSecret: S, webhookSecret: W } = localSecrets();
(async () => {
  for (let i = 0; i < 30; i++) { try { await fetch(base + "/login"); break; } catch { await new Promise((r) => setTimeout(r, 1000)); } }
  const c = newConversation("u1");
  const h = { "content-type": "application/json", "x-webhook-secret": W, authorization: `Bearer ${toolToken(S, sessionId(S, c))}` };
  const calls: [string, string, Record<string, string>, string | undefined][] = [
    ["POST", "/api/assistant/chat", { "content-type": "application/json" }, JSON.stringify({ message: "שאלה" })],
    ["POST", "/api/assistant/reset", { "content-type": "application/json" }, JSON.stringify({ conversation: conversationToken(S, c) })],
    ["POST", "/api/assistant/tools/operational", h, JSON.stringify({ scope: "all" })],
    ["POST", "/api/assistant/tools/tender-analysis", h, JSON.stringify({ tender_name: "x" })],
  ];
  let pass = 0, fail = 0;
  for (const [m, p, hd, b] of calls) {
    const r = await fetch(base + p, { method: m, headers: hd, body: b, redirect: "manual" });
    // Without a session, chat and reset first redirect to the login page (307), which is also blocked
    const blocked = r.status === 404 || (!p.includes("/tools/") && r.status === 307);
    const good = expect === "blocked" ? blocked : r.status !== 404;
    good ? pass++ : fail++;
    console.log(good ? "PASS" : "FAIL", p, r.status);
  }
  console.log(`${expect}: ${pass} passed, ${fail} failed`);
})();
