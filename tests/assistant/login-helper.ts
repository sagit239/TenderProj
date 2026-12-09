// Signs in the dev test user (values from env, never printed) and serves one page on localhost:4103
// that puts the session cookies in the browser (cookies are shared across localhost ports),
// then opens the app. Stops after one visit.
import http from "node:http";
import { createServerClient } from "@supabase/ssr";
(async () => {
  const jar = new Map<string, string>();
  const sb = createServerClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    cookies: { getAll: () => [...jar].map(([name, value]) => ({ name, value })), setAll: (cs) => cs.forEach((c) => jar.set(c.name, c.value)) },
  });
  const { error } = await sb.auth.signInWithPassword({ email: process.env.TEST_USER_EMAIL!, password: process.env.TEST_USER_PASSWORD! });
  if (error) { console.log("login failed"); process.exit(1); }
  const set = [...jar].map(([n, v]) => `document.cookie=${JSON.stringify(`${n}=${encodeURIComponent(v)}; path=/; max-age=28800; samesite=lax`)};`).join("");
  const srv = http.createServer((_, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<script>${set}location.href="http://localhost:3000/dashboard"</script>`);
    setTimeout(() => process.exit(0), 500);
  }).listen(4103, () => console.log("login helper ready"));
  setTimeout(() => { srv.close(); process.exit(0); }, 120000);
})();
