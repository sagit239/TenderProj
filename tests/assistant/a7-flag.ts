import { assistantAppOrigin, readAssistantConfig } from "@/lib/assistant/config";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(c ? "PASS" : "FAIL", n); };
const base = { ASSISTANT_ENABLED: "true", N8N_ASSISTANT_WEBHOOK_URL: "https://n8n.example.com/webhook/x", N8N_WEBHOOK_SECRET: "w".repeat(20), ASSISTANT_TOKEN_SECRET: "t".repeat(40) };
const st = (e: Record<string, string>) => readAssistantConfig({ ...base, ...e }).state;
ok("Vercel Production, no approval → off", st({ VERCEL_ENV: "production" }) === "off");
ok("Vercel Production, approval 'TRUE' → off", st({ VERCEL_ENV: "production", ASSISTANT_PRODUCTION_APPROVED: "TRUE" }) === "off");
ok("Vercel Production, approval '1' → off", st({ VERCEL_ENV: "production", ASSISTANT_PRODUCTION_APPROVED: "1" }) === "off");
ok("Vercel Production, approval 'true' → ready", st({ VERCEL_ENV: "production", ASSISTANT_PRODUCTION_APPROVED: "true" }) === "ready");
ok("production build outside Vercel, no approval → off (fails closed)", st({ NODE_ENV: "production" }) === "off");
ok("Vercel Preview without demo filter → invalid (fails closed)", st({ VERCEL_ENV: "preview", NODE_ENV: "production" }) === "invalid");
const demo = { ASSISTANT_DEMO_TENDER_PREFIX: "דמו -", ASSISTANT_DEMO_TENDER_IDS: "11111111-1111-4111-8111-111111111111, 22222222-2222-4222-8222-222222222222" };
ok("Vercel Preview with prefix and ids → ready", st({ VERCEL_ENV: "preview", NODE_ENV: "production", ...demo }) === "ready");
ok("Vercel Preview with prefix only → invalid", st({ VERCEL_ENV: "preview", ASSISTANT_DEMO_TENDER_PREFIX: "דמו -" }) === "invalid");
ok("Vercel Preview with ids only → invalid", st({ VERCEL_ENV: "preview", ASSISTANT_DEMO_TENDER_IDS: "11111111-1111-4111-8111-111111111111" }) === "invalid");
ok("prefix of 1 character → invalid", st({ ...demo, ASSISTANT_DEMO_TENDER_PREFIX: "ד" }) === "invalid");
ok("an id that is not a uuid → invalid", st({ ...demo, ASSISTANT_DEMO_TENDER_IDS: "11111111-1111-4111-8111-111111111111,not-an-id" }) === "invalid");
ok("ids list of only commas → invalid", st({ ...demo, ASSISTANT_DEMO_TENDER_IDS: " , ," }) === "invalid");
{
  const c = readAssistantConfig({ ...base, ...demo, ASSISTANT_DEMO_TENDER_PREFIX: "  דמו -  " });
  ok("prefix trimmed, ids trimmed and lower-cased", c.state === "ready" && c.demoFilter?.prefix === "דמו -" && c.demoFilter.ids.join() === "11111111-1111-4111-8111-111111111111,22222222-2222-4222-8222-222222222222");
  const d = readAssistantConfig({ ...base });
  ok("no demo settings → no filter (all tenders, local only)", d.state === "ready" && d.demoFilter === null);
}
ok("local dev → ready", st({ NODE_ENV: "development" }) === "ready");
ok("approved but not enabled → off", readAssistantConfig({ VERCEL_ENV: "production", ASSISTANT_PRODUCTION_APPROVED: "true" }).state === "off");
{
  const ai = { ASSISTANT_AI_ENABLED: "true" };
  const own = readAssistantConfig({ ...base, ...ai, N8N_ASSISTANT_SECRET: "a".repeat(24) });
  ok("own assistant secret is used when set", own.state === "ready" && own.ai?.webhookSecret === "a".repeat(24));
  const shared = readAssistantConfig({ ...base, ...ai });
  ok("no own secret → the shared one", shared.state === "ready" && shared.ai?.webhookSecret === "w".repeat(20));
  ok("own secret too short → invalid", readAssistantConfig({ ...base, ...ai, N8N_ASSISTANT_SECRET: "short" }).state === "invalid");
  ok("own secret equal to the token secret → invalid", readAssistantConfig({ ...base, ...ai, N8N_ASSISTANT_SECRET: "t".repeat(40) }).state === "invalid");
}
{
  const req = "https://req.example.com/api/assistant/chat";
  ok("ASSISTANT_APP_URL wins over APP_URL", assistantAppOrigin({ ASSISTANT_APP_URL: "https://tender-proj.vercel.app/", APP_URL: "https://other.example.com" }, req) === "https://tender-proj.vercel.app");
  ok("no ASSISTANT_APP_URL → APP_URL, as before", assistantAppOrigin({ APP_URL: "https://tender-proj-git-assistant-m15-sagit.vercel.app" }, req) === "https://tender-proj-git-assistant-m15-sagit.vercel.app");
  ok("invalid ASSISTANT_APP_URL → APP_URL", assistantAppOrigin({ ASSISTANT_APP_URL: "not a url", APP_URL: "https://a.example.com" }, req) === "https://a.example.com");
  ok("neither set → the request address", assistantAppOrigin({}, req) === "https://req.example.com");
}
console.log(`A7 flag: ${pass} passed, ${fail} failed`);
