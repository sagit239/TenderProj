// ADR-43: the assistant with its AI path off. Signs in the dev test user (values from env, never
// printed) and checks that operational questions are answered from the database, that every other
// question gets the fixed reply, that conversation memory (follow-ups) works, and that the tool
// routes do not exist. Run with: dev-with-mocks.mjs --no-ai (or --prod-check --approved --no-ai).
// The caller also checks that tests/assistant/.local/assistant-requests.jsonl was not written.
import { createServerClient } from "@supabase/ssr";
import { NO_AI_REPLY } from "@/lib/assistant/intent";

const base = process.argv[2] ?? "http://localhost:3000";
(async () => {
  const jar = new Map<string, string>();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => cs.forEach((c) => jar.set(c.name, c.value)) },
  });
  const { error } = await sb.auth.signInWithPassword({ email: process.env.TEST_USER_EMAIL!, password: process.env.TEST_USER_PASSWORD! });
  if (error) { console.log("login failed"); process.exit(1); }
  const cookie = [...jar].map(([n, v]) => `${n}=${encodeURIComponent(v)}`).join("; ");
  let pass = 0, fail = 0;
  const check = (n: string, good: boolean, info: unknown = "") => { good ? pass++ : fail++; console.log(good ? "PASS" : "FAIL", n, info); };

  const html = await (await fetch(base + "/dashboard", { headers: { cookie } })).text();
  check("launcher shown", html.includes("עוזר המכרזים"));

  let conversation: string | null = null;
  let follow_up: unknown = null;
  const ask = async (message: string, extra: Record<string, unknown> = {}) => {
    const t = Date.now();
    const r = await fetch(base + "/api/assistant/chat", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ message, conversation, follow_up, ...extra }),
    });
    const b = (await r.json().catch(() => ({}))) as Record<string, any>;
    if (b.conversation) conversation = b.conversation;
    follow_up = b.follow_up ?? null;
    return { status: r.status, ms: Date.now() - t, ...b };
  };

  const a1 = await ask("אילו משימות באיחור?");
  check("operational: overdue tasks", a1.status === 200 && a1.mode === "direct" && /משימ/.test(a1.reply) && a1.reply !== NO_AI_REPLY, `${a1.status} ${a1.ms}ms`);
  const a2 = await ask("ומה מהן פתוחות?");
  check("follow-up uses the conversation", a2.status === 200 && a2.mode === "direct" && a2.reply !== NO_AI_REPLY, `${a2.status}`);
  const a3 = await ask("אילו מועדים יש בשבוע הקרוב?");
  check("operational: deadlines", a3.status === 200 && a3.mode === "direct" && a3.reply !== NO_AI_REPLY, `${a3.status}`);
  const a4 = await ask("מה הסטטוס של כל המכרזים?");
  check("operational: statuses", a4.status === 200 && a4.mode === "direct" && a4.reply !== NO_AI_REPLY, `${a4.status}`);
  // ADR-45: the stored analysis is answered from the database, without AI
  const a5 = await ask("אילו סעיפים בעייתיים יש במכרזים?");
  check("content across tenders: from the database", a5.status === 200 && a5.mode === "direct" && a5.reply !== NO_AI_REPLY && /סעיפים בעייתיים/.test(a5.reply), `${a5.status} ${a5.ms}ms`);
  let c1 = await ask("מה תנאי הסף של מכרז הכפפות?");
  if (/לאיזה מהם/.test(c1.reply ?? "")) {
    // Several glove tenders: answer the question with one of the listed names, as a user would
    const choice = (c1.reply as string).split("\n").find((l) => l.startsWith("• "))!.slice(2).replace(/ \(מס' .*\)$/, "");
    check("ambiguous name → asks which tender", true, choice);
    c1 = await ask(choice);
  }
  check("threshold of one tender: from the database", c1.status === 200 && c1.mode === "direct" && c1.reply !== NO_AI_REPLY && /תנאי סף/.test(c1.reply), c1.reply?.split("\n")[0]);
  const c2 = await ask("ומה עם הערבויות?");
  check("follow-up keeps the tender", c2.status === 200 && /ערבויות|ערבות/.test(c2.reply) && /כפפות/.test(c2.reply), c2.reply?.split("\n")[0]);
  const c3 = await ask("מתי צריך להגיש שאלות הבהרה?");
  check("clarification date of the conversation's tender", c3.status === 200 && /שאלות הבהרה/.test(c3.reply) && c3.reply !== NO_AI_REPLY, c3.reply?.split("\n")[0]);
  const c4 = await ask("אילו שאלות הבהרה כדאי לשלוח?");
  check("suggested clarification questions", c4.status === 200 && c4.reply !== NO_AI_REPLY && Array.isArray(c4.sources), c4.reply?.split("\n")[0]);
  const c5 = await ask("מה הדרישות?");
  check("requirements with source links", c5.status === 200 && c5.reply !== NO_AI_REPLY && c5.sources?.some((s: { href: string }) => /tab=summary/.test(s.href)), c5.reply?.split("\n")[0]);
  follow_up = null;
  const c6 = await ask("מה תנאי הסף של מכרז 99999999?");
  check("unknown tender number: says so", c6.status === 200 && /לא נמצא מכרז עם המספר/.test(c6.reply), c6.reply);
  // Production acceptance (13.12), asked from the page of the demo gloves tender
  const GLOVES = "32d5ec05-94a0-4fea-b259-52541feb528a";
  const p1 = await ask("איזה מכרזים צריך להגיש החודש?", { tender_id: GLOVES, follow_up: null });
  check("submissions this month: all tenders, not the page's, no issues", p1.status === 200 && /מועדי הגשה/.test(p1.reply) && /החודש/.test(p1.reply) && /במכרזים הפעילים/.test(p1.reply) && !/לתשומת לב/.test(p1.reply), p1.reply?.split("\n")[0]);
  const p2 = await ask("מי מטפל במשימות הפתוחות?", { tender_id: GLOVES, follow_up: null });
  check("who handles the open tasks: by assignee", p2.status === 200 && /חלוקה לפי אחראים/.test(p2.reply) && /ללא אחראי/.test(p2.reply), p2.reply?.split("\n").slice(0, 3).join(" | "));
  // Production acceptance, round 2: past dates of this month, an exact date, passed submissions
  const p3 = await ask("אילו מועדי הגשה עברו?", { tender_id: GLOVES, follow_up: null });
  check("passed submissions of active tenders, marked", p3.status === 200 && /מאוחדת/.test(p3.reply) && /המועד עבר, והמכרז עדיין בסטטוס בבדיקה/.test(p3.reply), p3.reply?.split("\n").slice(0, 2).join(" | "));
  const p4 = await ask("איזה מכרז צריך להגיש ב-15.12.26?", { tender_id: GLOVES, follow_up: null });
  check("submissions on an exact date", p4.status === 200 && /בתאריך 15\/12\/2026/.test(p4.reply) && /6323/.test(p4.reply) && !/כפפות/.test(p4.reply), p4.reply?.split("\n").slice(0, 2).join(" | "));
  const p5 = await ask("מה צריך להגיש עד סוף החודש?", { tender_id: GLOVES, follow_up: null });
  check("submissions until the end of the month", p5.status === 200 && /עד סוף החודש/.test(p5.reply) && /30\/12\/2026/.test(p5.reply), p5.reply?.split("\n")[0]);
  const a6 = await ask("ספר לי בדיחה");
  check("unknown question: fixed reply", a6.status === 200 && a6.reply === NO_AI_REPLY, `${a6.status}`);
  const a7 = await ask("סמן את המשימה כבוצעה");
  check("change request refused", a7.status === 200 && /רק לענות על שאלות/.test(a7.reply), `${a7.status}`);

  // Another user's or a forged conversation token is not accepted: a new conversation starts
  const forged = await ask("אילו משימות באיחור?", { conversation: "x.y" });
  check("forged conversation is replaced", forged.status === 200 && forged.expired === true, forged.expired);

  const reset = await fetch(base + "/api/assistant/reset", { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ conversation }) });
  check("new conversation (reset) works without n8n", reset.status === 204, reset.status);
  for (const tool of ["operational", "tender-analysis"]) {
    const r = await fetch(`${base}/api/assistant/tools/${tool}`, { method: "POST", headers: { "content-type": "application/json", "x-webhook-secret": "x".repeat(32) }, body: "{}" });
    check(`tool route ${tool} does not exist`, r.status === 404, r.status);
  }

  // Without a session nothing is answered
  const anon = await fetch(base + "/api/assistant/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "אילו משימות באיחור?" }), redirect: "manual" });
  check("signed-out user gets nothing", anon.status === 401 || anon.status === 307, anon.status);

  await sb.auth.signOut();
  console.log(`no-ai: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
