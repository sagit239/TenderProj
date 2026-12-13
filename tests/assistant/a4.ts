import { createAdminClient } from "@/lib/db/admin";
import { loadDirectory, privacyMapFor, getOperationalData, getTenderAnalysis, activeOnly, nearestSubmission } from "@/lib/assistant/data";
import { readSourceId, sourceKey } from "@/lib/assistant/tokens";
import fs from "node:fs";
let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, info?: unknown) => { cond ? pass++ : fail++; console.log(cond ? "PASS" : "FAIL", name, info ?? ""); };
// The user's tested n8n code node, with only the data source swapped (verbatim logic)
const n8nCode = (data: any[], q: any, today: string) => {
  const normalize = (v: any) => String(v ?? '').replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,'').trim().replace(/^מכרז\s+/, '').trim();
  function classify(t: any, today: string) {
    const done=t.status==='הושלמה';
    const valid=typeof t.due_date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(t.due_date) && !isNaN(Date.parse(t.due_date)) && new Date(t.due_date).toISOString().slice(0,10)===t.due_date;
    return {...t,is_done:done,is_overdue:!done && valid && t.due_date<today};
  }
  function run(q: any, today: string) {
    const scope=String(q.scope??'').trim().toLowerCase();
    const name=normalize(q.tender_name);
    const base={source:'x',as_of:today,scope};
    if (!['single','all'].includes(scope) || (scope==='single'&&!name)) return {...base,found:false,message:'יש לציין היקף ושם מכרז תקינים',tenders:[],overdue_tasks:[]};
    const tenders=data.filter(t=>scope==='all'||normalize(t.tender_name)===name).map(t=>({...t,tasks:t.tasks.map((x: any)=>classify(x,today))}));
    const tasks=tenders.flatMap(t=>t.tasks.map((x: any)=>({...x,tender_name:t.tender_name})));
    return {...base,found:tenders.length>0,message:tenders.length?'':'לא נמצא מידע עבור המכרז המבוקש',tenders,overdue_tasks:tasks.filter((t: any)=>t.is_overdue),open_tasks:tasks.filter((t: any)=>!t.is_done),completed_tasks:tasks.filter((t: any)=>t.is_done)};
  }
  return run(q, today);
};
(async () => {
  const db = createAdminClient();
  const dir = await loadDirectory(db);
  const map = privacyMapFor("test-alias-key", dir, ["Acme"]);
  const srcKey = sourceKey("x".repeat(40), "sid-test");
  ok("directory loaded", dir.tenders.length > 0 && dir.members.length > 0, `${dir.tenders.length} tenders, ${dir.members.length} members`);
  const secrets = [...dir.members.map((m) => m.name), ...dir.tenders.map((t) => t.name)];
  const { data: emails } = await db.from("team_members").select("email");
  const forbidden = [...secrets, ...(emails ?? []).map((e: any) => e.email).filter(Boolean)];
  const leak = (obj: unknown) => { const s = JSON.stringify(obj); return forbidden.filter((f) => f && f.length >= 2 && s.includes(f)).length; };
  const all = await getOperationalData(db, dir, map, { scope: "all" });
  // General questions: active tenders only (ADR-49)
  const active = activeOnly(dir.tenders);
  ok("operational all: active tenders only", all.tenders.length === active.length && all.tenders.every((x) => active.some((a) => map.tenderName(a.id) === x.tender_name)), `${all.tenders.length}/${active.length}`);
  const { count } = await db.from("tasks").select("id", { count: "exact", head: true }).in("tender_id", active.map((a) => a.id));
  ok("operational all: task count", all.tenders.reduce((n, t) => n + t.tasks.length, 0) === count, count);
  ok("operational all: no names/emails", leak(all) === 0, leak(all));
  ok("operational: no details/email keys", !/"details"|"email"|"role"/.test(JSON.stringify(all)));
  // Dummy tender in dev: pick the active tender with the most tasks
  const big = active.map((t) => ({ t, n: all.tenders.find((x) => x.tender_name === map.tenderName(t.id))!.tasks.length })).sort((a, b) => b.n - a.n)[0].t;
  const part = big.name.replace(/^מכרז\s+/, "").split(/\s+/).slice(0, 2).join(" ");
  const single = await getOperationalData(db, dir, map, { scope: "single", tender_name: part });
  ok("single by partial real name resolves", single.tenders.length === 1 && single.resolved_tender_name === map.tenderName(big.id), single.resolved_tender_name);
  const byAlias = await getOperationalData(db, dir, map, { scope: "single", tender_name: map.tenderName(big.id) });
  ok("single by alias resolves", byAlias.tenders.length === 1);
  const none = await getOperationalData(db, dir, map, { scope: "single", tender_name: "אין מכרז כזה בכלל" });
  ok("single unknown → empty", none.tenders.length === 0 && none.resolved_tender_name === null);
  // Run the user's n8n logic on the real-shaped data
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
  const r1 = n8nCode(all.tenders, { scope: "all" }, today);
  const r2 = n8nCode(single.tenders, { scope: "single", tender_name: single.resolved_tender_name }, today);
  ok("n8n logic: all found", r1.found === true && r1.open_tasks.length + r1.completed_tasks.length === count);
  ok("n8n logic: single matches alias", r2.found === true && r2.tenders.length === 1);
  // Compare overdue with the app rule (exact time) vs n8n rule (date)
  const { data: rawTasks } = await db.from("tasks").select("due_at, is_done, tender_id");
  const appOverdue = (rawTasks ?? []).filter((t: any) => !t.is_done && t.due_at && new Date(t.due_at).getTime() < Date.now()).length;
  console.log(`INFO overdue: app rule ${appOverdue}, n8n rule ${r1.overdue_tasks.length}, open ${r1.open_tasks.length}, done ${r1.completed_tasks.length}`);
  const analysis: any = await getTenderAnalysis(db, dir, map, srcKey, { tender_name: map.tenderName(big.id) });
  const [req, dl, iss] = await Promise.all(["requirements", "deadlines", "issues"].map((t) => db.from(t).select("id", { count: "exact", head: true }).eq("tender_id", big.id)));
  ok("analysis found", analysis.found === true && analysis.has_analysis === (req.count! + dl.count! + iss.count! > 0));
  ok("analysis: tender number only from its field", (analysis.tender_number === null) === !big.tender_number?.trim());
  ok("analysis: passed flags", typeof analysis.submission_deadline_passed === "boolean" && analysis.deadlines.every((d: any) => typeof d.passed === "boolean"));
  // The nearest submission deadline, picked in code from the active tenders
  const near = await nearestSubmission(db, dir);
  const { data: subs } = await db.from("deadlines").select("tender_id, due_at").eq("type", "submission").gte("due_at", new Date().toISOString()).in("tender_id", active.map((a) => a.id)).order("due_at").limit(1);
  ok("nearest submission: active and not passed", subs?.length ? near.kind !== "none" && (near.kind === "found" ? near.tenderId === subs[0].tender_id : near.tenderIds.includes(subs[0].tender_id)) : near.kind === "none", near);
  ok("analysis counts", analysis.requirements.length === req.count && analysis.deadlines.length === dl.count && analysis.issues.length === iss.count,
    `${analysis.requirements.length}/${req.count} req, ${analysis.deadlines.length}/${dl.count} deadlines, ${analysis.issues.length}/${iss.count} issues, ${analysis.tasks.length} tasks`);
  ok("analysis no names/emails", leak(analysis) === 0, leak(analysis));
  const ids = [...analysis.requirements, ...analysis.deadlines, ...analysis.issues, ...analysis.tasks].flatMap((x: any) => x.source_ids);
  ok("analysis has source ids", ids.length > 0, ids.length);
  ok("all source ids verify", ids.every((id: string) => readSourceId(srcKey, id)));
  const amb: any = await getTenderAnalysis(db, dir, map, srcKey, { tender_name: "מכרז" });
  ok("ambiguous or none for generic word", amb.found === false);
  const nf: any = await getTenderAnalysis(db, dir, map, srcKey, { tender_name: "zzzz" });
  ok("analysis not found", nf.found === false && nf.message);
  const src = fs.readFileSync("lib/assistant/data.ts", "utf8");
  ok("read-only module", !/\.(insert|update|delete|upsert|rpc)\(/.test(src));
  console.log(`A4: ${pass} passed, ${fail} failed`);
})();
