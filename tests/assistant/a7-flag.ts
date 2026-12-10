import { readAssistantConfig } from "@/lib/assistant/config";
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
console.log(`A7 flag: ${pass} passed, ${fail} failed`);
