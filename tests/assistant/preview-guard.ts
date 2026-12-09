// The Preview database guard (lib/preview-guard.ts), with fake keys and a fake network: no real
// key or database is used here
import { assertPreviewDatabase, previewDatabaseProblems } from "@/lib/preview-guard";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, info?: unknown) => {
  if (cond) pass++;
  else fail++;
  console.log(cond ? "PASS" : "FAIL", name, info === undefined ? "" : JSON.stringify(info));
};

const REF = "devprojectref0000001";
const OTHER = "prodprojectref000002";
const jwt = (claims: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.c2ln`;
const good = {
  VERCEL_ENV: "preview",
  PREVIEW_SUPABASE_REF: REF,
  NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ iss: "supabase", ref: REF, role: "anon" }),
  SUPABASE_SERVICE_ROLE_KEY: jwt({ iss: "supabase", ref: REF, role: "service_role" }),
};
// Fake project: accepts only the keys ending in "-dev", like a real project accepts only its own keys
const calls: string[] = [];
const fakeFetch = async (url: string, init: { headers: Record<string, string> }) => {
  calls.push(url);
  return { status: url.startsWith(`https://${REF}.supabase.co/`) && init.headers.apikey.endsWith("-dev") ? 200 : 401 };
};
const offline = async () => { throw new Error("network down"); };
const check = (env: Record<string, string | undefined>, f = fakeFetch) => previewDatabaseProblems(env, f);

(async () => {
  ok("all from tenders-dev → no problems", (await check(good)).length === 0);
  ok("ref missing → blocked", (await check({ ...good, PREVIEW_SUPABASE_REF: undefined }))[0] === "PREVIEW_SUPABASE_REF is missing or invalid");
  ok("ref empty → blocked", (await check({ ...good, PREVIEW_SUPABASE_REF: " " })).length === 1);
  ok("ref not a project ref → blocked", (await check({ ...good, PREVIEW_SUPABASE_REF: "https://x.supabase.co" })).length === 1);
  ok("URL of another project → blocked", (await check({ ...good, NEXT_PUBLIC_SUPABASE_URL: `https://${OTHER}.supabase.co` }))[0] === "NEXT_PUBLIC_SUPABASE_URL is not the Preview database");
  ok("URL missing → blocked", (await check({ ...good, NEXT_PUBLIC_SUPABASE_URL: undefined })).length === 1);
  ok("URL lookalike domain → blocked", (await check({ ...good, NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co.evil.example` })).length === 1);
  ok("URL with trailing slash → accepted", (await check({ ...good, NEXT_PUBLIC_SUPABASE_URL: `https://${REF}.supabase.co/` })).length === 0);
  ok("anon key of another project → blocked", (await check({ ...good, NEXT_PUBLIC_SUPABASE_ANON_KEY: jwt({ ref: OTHER, role: "anon" }) }))[0] === "NEXT_PUBLIC_SUPABASE_ANON_KEY does not belong to the Preview database");
  ok("service key of another project → blocked", (await check({ ...good, SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: OTHER, role: "service_role" }) }))[0] === "SUPABASE_SERVICE_ROLE_KEY does not belong to the Preview database");
  ok("service key missing → blocked", (await check({ ...good, SUPABASE_SERVICE_ROLE_KEY: undefined }))[0] === "SUPABASE_SERVICE_ROLE_KEY is missing");
  ok("anon key missing → blocked", (await check({ ...good, NEXT_PUBLIC_SUPABASE_ANON_KEY: "" }))[0] === "NEXT_PUBLIC_SUPABASE_ANON_KEY is missing");
  ok("keys swapped (wrong roles) → both blocked", (await check({ ...good, NEXT_PUBLIC_SUPABASE_ANON_KEY: good.SUPABASE_SERVICE_ROLE_KEY, SUPABASE_SERVICE_ROLE_KEY: good.NEXT_PUBLIC_SUPABASE_ANON_KEY })).length === 2);
  ok("unknown key format → blocked", (await check({ ...good, SUPABASE_SERVICE_ROLE_KEY: "not-a-key" }))[0] === "SUPABASE_SERVICE_ROLE_KEY has an unknown format");
  ok("broken JWT → blocked", (await check({ ...good, NEXT_PUBLIC_SUPABASE_ANON_KEY: "a.%%%.c" })).length === 1);
  // New-style keys: the project must accept them
  calls.length = 0;
  const newKeys = { ...good, NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abc-dev", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abc-dev" };
  ok("new-style keys accepted by tenders-dev → no problems", (await check(newKeys)).length === 0);
  ok("new-style keys are checked against the tenders-dev address only", calls.length === 2 && calls.every((c) => c.startsWith(`https://${REF}.supabase.co/`)), calls);
  ok("new-style keys of another project → blocked", (await check({ ...newKeys, NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_abc-prod", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_abc-prod" })).length === 2);
  ok("publishable key given as the service key → blocked", (await check({ ...newKeys, SUPABASE_SERVICE_ROLE_KEY: "sb_publishable_abc-dev" }))[0] === "SUPABASE_SERVICE_ROLE_KEY has an unknown format");
  ok("network down → blocked (fails closed)", (await check(newKeys, offline)).length === 2);
  // When the guard runs at all
  const throws = async (env: Record<string, string | undefined>) => { try { await assertPreviewDatabase(env); return false; } catch { return true; } };
  ok("Production, nothing set → not checked", !(await throws({ VERCEL_ENV: "production" })));
  ok("local build (no VERCEL_ENV), nothing set → not checked", !(await throws({})));
  ok("Vercel development → not checked", !(await throws({ VERCEL_ENV: "development" })));
  ok("Preview, nothing set → build blocked", await throws({ VERCEL_ENV: "preview" }));
  // The error names variables, never values
  let message = "";
  try { await assertPreviewDatabase({ ...good, NEXT_PUBLIC_SUPABASE_URL: `https://${OTHER}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: "sb_secret_leak-me" }); } catch (e) { message = String(e); }
  ok("error message has no address or key", message.includes("Preview build blocked") && !message.includes(OTHER) && !message.includes(REF) && !message.includes("leak-me"));
  console.log(`Preview guard: ${pass} passed, ${fail} failed`);
})();
