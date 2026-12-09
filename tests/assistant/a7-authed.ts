// Signs in the dev test user (values from env, never printed), then calls chat and reset with the session cookies
import { createServerClient } from "@supabase/ssr";
const [base, expect] = [process.argv[2], process.argv[3]];
(async () => {
  const jar = new Map<string, string>();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => cs.forEach((c) => jar.set(c.name, c.value)) },
  });
  const { error } = await sb.auth.signInWithPassword({ email: process.env.TEST_USER_EMAIL!, password: process.env.TEST_USER_PASSWORD! });
  if (error) { console.log("login failed"); return; }
  const cookie = [...jar].map(([n, v]) => `${n}=${encodeURIComponent(v)}`).join("; ");
  const page = await fetch(base + "/dashboard", { headers: { cookie }, redirect: "manual" });
  const html = await page.text();
  const launcher = html.includes("עוזר המכרזים");
  let pass = 0, fail = 0;
  const check = (n: string, good: boolean, info: unknown) => { good ? pass++ : fail++; console.log(good ? "PASS" : "FAIL", n, info); };
  check("dashboard loads for the logged-in user", page.status === 200, page.status);
  check(expect === "blocked" ? "launcher not in page" : "launcher in page", expect === "blocked" ? !launcher : launcher, launcher);
  for (const p of ["/api/assistant/chat", "/api/assistant/reset"]) {
    const r = await fetch(base + p, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ message: "שאלה", conversation: "x.y" }), redirect: "manual" });
    check(p, expect === "blocked" ? r.status === 404 : r.status !== 404 && r.status !== 307, r.status);
  }
  await sb.auth.signOut();
  console.log(`${expect} (logged in): ${pass} passed, ${fail} failed`);
})();
