// ADR-49: the assistant as Vercel Production with the AI path approved and its own n8n secret.
// Run against: dev-with-mocks.mjs --prod-check --approved --ai-approved --own-secret (port 3001).
// Signs in the dev test user (values from env, never printed). Checks that the questions answered
// directly today stay direct (no request to n8n), that content and open questions reach the agent,
// that the agent's tool calls pass with the assistant's own secret only, and that the memory works.
import fs from "node:fs";
import path from "node:path";
import { createServerClient } from "@supabase/ssr";

const base = process.argv[2] ?? "http://localhost:3001";
const log = path.join(process.cwd(), "tests/assistant/.local/assistant-requests.jsonl");
const secrets = JSON.parse(fs.readFileSync(path.join(process.cwd(), "tests/assistant/.local/secrets.json"), "utf8"));
const entries = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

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

  let conversation: string | null = null;
  let follow_up: unknown = null;
  const ask = async (message: string, extra: Record<string, unknown> = {}) => {
    const before = entries().length;
    const r = await fetch(base + "/api/assistant/chat", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ message, conversation, follow_up, ...extra }),
    });
    const b = (await r.json().catch(() => ({}))) as Record<string, any>;
    if (b.conversation) conversation = b.conversation;
    follow_up = b.follow_up ?? null;
    return { status: r.status, sent: entries().slice(before), ...b };
  };

  check("the assistant has its own secret in this run", typeof secrets.assistantSecret === "string" && secrets.assistantSecret !== secrets.webhookSecret);

  // Answered directly today: they must stay direct, with nothing sent to n8n
  for (const q of [
    "אילו משימות באיחור?",
    "מה הסטטוס של כל המכרזים?",
    "אילו מועדים יש בשבוע הקרוב?",
    "מתי צריך להגיש שאלות הבהרה?",
    "מה מועדי ההגשה הקרובים?",
    "אילו משימות חשובות פתוחות?",
  ]) {
    conversation = null; follow_up = null;
    const a = await ask(q);
    check(`direct, nothing sent to n8n: ${q}`, a.status === 200 && a.mode === "direct" && a.sent.length === 0, `${a.status} ${a.mode} sent=${a.sent.length}`);
  }

  // Open questions reach the agent, which calls the tools with the assistant's own secret
  conversation = null; follow_up = null;
  const t1 = await ask("על מה עובדת דנה?");
  const hooks1 = t1.sent.filter((e: any) => e.kind === "webhook");
  check("open question → the agent (mode ai)", t1.status === 200 && t1.mode === "ai" && hooks1.length === 1, `${t1.status} ${t1.mode}`);
  check("the webhook got the assistant's own secret", hooks1.every((e: any) => e.secretOk === true));
  const tools1 = t1.sent.filter((e: any) => e.kind === "tool");
  check("the agent's tool call passed with the own secret", tools1.length > 0 && tools1.every((e: any) => e.status === 200), tools1.map((e: any) => e.status));

  const m = await ask("מה שאלתי קודם?");
  check("conversation memory", m.status === 200 && m.mode === "ai" && /דנה|K|אחראי/.test(m.reply ?? ""), m.reply);

  // ADR-49: "the tender that is submitted first" is picked in code, from the active tenders and
  // the nearest deadline that has not passed; the agent gets that one tender only. Asked twice,
  // from the dashboard and from a tender's page, it is the same tender.
  const picked: string[] = [];
  for (const extra of [{}, { tender_id: process.env.PROD_AI_PAGE_TENDER ?? null }]) {
    conversation = null; follow_up = null;
    const n = await ask("מה מטריד אותך בתנאים של המכרז שמוגש הכי מוקדם?", extra);
    const hook = n.sent.find((e: any) => e.kind === "webhook");
    const data = hook?.body?.data;
    if (n.mode === "direct") {
      check("nearest: no upcoming deadline → a direct reply, nothing sent", n.sent.length === 0 && /אין מכרז פעיל|על איזה/.test(n.reply ?? ""), n.reply);
      continue;
    }
    const one = Array.isArray(data) && data.length === 1 ? data[0] : null;
    check("nearest: one tender sent, chosen by the app", !!one && one.found === true && typeof one.selected_because === "string", data?.length);
    check("nearest: its submission deadline has not passed", !!one && one.submission_deadline_passed === false, one?.submission_deadline);
    check("nearest: the tender number comes only from its field", !!one && (one.tender_number === null || /^מספר [A-Z0-9]{3,8}$/.test(one.tender_number)), one?.tender_number);
    if (one) picked.push(one.selected_because);
  }
  check("nearest: the same tender from the dashboard and from a page", picked.length < 2 || picked[0] === picked[1]);

  // The tool routes refuse the shared secret of automations 1 and 2
  const r = await fetch(base + "/api/assistant/tools/operational", {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-secret": secrets.webhookSecret, authorization: "Bearer x" },
    body: JSON.stringify({ tender_name: "", scope: "all" }),
  });
  check("tool route refuses the shared automations secret", r.status === 401 || r.status === 403, r.status);

  console.log(`Production AI: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
