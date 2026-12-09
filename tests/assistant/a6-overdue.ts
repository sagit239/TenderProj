// Overdue edge cases: the assistant's task state must equal the app rule (isOverdue) everywhere
import { taskState, getOperationalData, loadDirectory, privacyMapFor } from "@/lib/assistant/data";
import { isOverdue } from "@/lib/analysis";
import { createAdminClient } from "@/lib/db/admin";
import { aliasKey } from "@/lib/assistant/tokens";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, info?: unknown) => { c ? pass++ : fail++; console.log(c ? "PASS" : "FAIL", n, info === undefined ? "" : JSON.stringify(info)); };
const at = (s: string) => Date.parse(s);
const due = (iso: string | null, is_done = false) => ({ due_at: iso, is_done });

// Winter (UTC+2)
const d1 = due("2026-12-09T09:00:00+02:00");
ok("due today 09:00, now 10:00 → overdue", taskState(d1, at("2026-12-09T10:00:00+02:00")).is_overdue === true);
ok("due today 09:00, now 08:59 → not overdue", taskState(d1, at("2026-12-09T08:59:00+02:00")).is_overdue === false);
ok("due exactly now → not overdue", taskState(d1, at("2026-12-09T09:00:00+02:00")).is_overdue === false);
ok("due today 23:59, now noon → not overdue (date rule would also say no)", taskState(due("2026-12-09T23:59:00+02:00"), at("2026-12-09T12:00:00+02:00")).is_overdue === false);
ok("done and past → not overdue", taskState(due("2026-01-01T09:00:00+02:00", true), at("2026-12-09T12:00:00+02:00")).is_overdue === false);
ok("no due date → not overdue, no date", JSON.stringify(taskState(due(null), Date.now())) === JSON.stringify({ status: "פתוחה", due_date: null, due_time: null, is_overdue: false }));
// Israel midnight: 00:30 Israel is still the previous day in UTC
const m = taskState(due("2026-12-10T00:30:00+02:00"), at("2026-12-10T01:00:00+02:00"));
ok("00:30 Israel → Israel date and time, overdue at 01:00", m.due_date === "2026-12-10" && m.due_time === "00:30" && m.is_overdue, m);
const m2 = taskState(due("2026-12-09T23:30:00+02:00"), at("2026-12-09T22:00:00Z"));
ok("23:30 Israel = 21:30Z; now 22:00Z (00:00 Israel next day) → overdue, date stays Israel's", m2.due_date === "2026-12-09" && m2.is_overdue, m2);
// Summer time (UTC+3)
const s = taskState(due("2026-07-01T00:30:00+03:00"), at("2026-07-01T00:29:00+03:00"));
ok("summer 00:30 Israel → date 07-01, time 00:30, not yet overdue", s.due_date === "2026-07-01" && s.due_time === "00:30" && !s.is_overdue, s);
// DST switch day (Israel: 2026-03-27 02:00 → 03:00)
const dst = taskState(due("2026-03-27T03:30:00+03:00"), at("2026-03-27T01:00:00Z"));
ok("DST change day: 03:30 IDT = 00:30Z, now 01:00Z → overdue", dst.due_time === "03:30" && dst.is_overdue, dst);
// Identity with the app rule on many random cases
let same = true;
for (let i = 0; i < 5000; i++) {
  const d = Date.UTC(2026, 0, 1) + Math.random() * 365 * 864e5, n = d + (Math.random() - 0.5) * 3 * 864e5;
  const t = due(new Date(d).toISOString(), Math.random() < 0.2);
  if (taskState(t, n).is_overdue !== isOverdue(t, n)) same = false;
}
ok("5000 random cases equal isOverdue", same);

(async () => {
  // Against tenders-dev: the assistant's count equals the app rule on the same rows at the same moment
  const db = createAdminClient();
  const now = Date.now();
  const dir = await loadDirectory(db);
  const map = privacyMapFor(aliasKey("x".repeat(40), "s".repeat(40)), dir, []);
  const r = await getOperationalData(db, dir, map, { scope: "all" }, now);
  const sent = r.tenders.flatMap((t) => t.tasks).filter((x) => x.is_overdue).length;
  const { data } = await db.from("tasks").select("due_at, is_done, tender_id");
  const { data: tl } = await db.from("tenders").select("id, status");
  const active = new Set((tl ?? []).filter((x: any) => ["reviewing", "preparing"].includes(x.status)).map((x: any) => x.id));
  const app = (data ?? []).filter((t: any) => active.has(t.tender_id) && isOverdue(t, now)).length;
  ok("dev data, all tenders: assistant overdue = dashboard rule (active tenders)", sent === app, { sent, app });
  const tasks = r.tenders.flatMap((t) => t.tasks).map((t) => ({ ...t, is_done: t.status === "הושלמה", is_overdue: t.status !== "הושלמה" && t.is_overdue === true }));
  ok("planned n8n classify keeps the count", tasks.filter((t) => t.is_overdue).length === app);
  // A single archived tender: counted like on its own page
  const arch = (tl ?? []).find((x: any) => !["reviewing", "preparing"].includes(x.status));
  if (arch) {
    const s = await getOperationalData(db, dir, map, { scope: "single", tender_name: map.tenderName(arch.id) }, now);
    const page = (data ?? []).filter((t: any) => t.tender_id === arch.id && isOverdue(t, now)).length;
    const got = s.tenders.flatMap((t) => t.tasks).filter((x) => x.is_overdue).length;
    ok("single archived tender = its tender page", got === page, { got, page });
  }
  console.log(`A6: ${pass} passed, ${fail} failed`);
})();
