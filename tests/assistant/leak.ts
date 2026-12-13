// Scans everything the app sent to the mock n8n (webhook bodies and tool responses)
import { createAdminClient } from "@/lib/db/admin";
import fs from "node:fs";
(async () => {
  const db = createAdminClient();
  const [m, t] = await Promise.all([db.from("team_members").select("name, email"), db.from("tenders").select("name")]);
  const forbidden = [...(m.data ?? []).flatMap((x: any) => [x.name, x.email, ...x.name.split(/\s+/)]), ...(t.data ?? []).map((x: any) => x.name), "Acme", "גזית", "@", "http://", "https://"]
    .filter((f) => f && f.length >= 2);
  const lines = fs.readFileSync(process.argv[2], "utf8").trim().split("\n").map((l) => JSON.parse(l));
  let checked = 0, leaks = 0;
  for (const l of lines) {
    // The app_origin field is the app's own address, sent on purpose for the allow-list check
    const payload = l.kind === "webhook" ? { ...l.body, app_origin: undefined, tool_token: undefined } : l.kind === "tool" ? l.response : null;
    if (!payload) continue;
    checked++;
    const s = JSON.stringify(payload);
    // Whole words, with up to two Hebrew prefix letters: "דמו" inside "שקדמו" is not the name "דמו"
    const word = (f: string) => /^[\p{L}\p{N}]/u.test(f) && /[\p{L}\p{N}]$/u.test(f)
      ? new RegExp(`(?<![\\p{L}\\p{N}])[ובכלמשה]{0,2}${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(s)
      : s.includes(f);
    const found = forbidden.filter(word);
    if (found.length) { leaks++; console.log("LEAK in", l.kind, l.tool ?? "", "→", found.length, "terms"); }
  }
  console.log(`leak scan: ${checked} payloads checked, ${leaks} with leaks`);
})();
