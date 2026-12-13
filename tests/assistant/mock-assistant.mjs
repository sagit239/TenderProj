// Mock of the "Tender Manager AI Assistant" n8n workflow, with a rule-based fake model (no Gemini).
// Mirrors the planned n8n setup: Header Auth, action chat/reset, app_origin allow-list, the two
// sub-workflows calling the app tools with the tool token, and the user's own operational code node.
// Mode (.local/assistant-mode.txt): ok | quota | slow | fail | notjson | badshape | badorigin
import http from "node:http";
import fs from "node:fs";
const dir = new URL("./.local/", import.meta.url);
fs.mkdirSync(dir, { recursive: true });
const SECRET = process.env.MOCK_SECRET;
// 3001: the Production check (dev-with-mocks.mjs --prod-check)
const ALLOWED_ORIGINS = ["http://localhost:3000", "http://localhost:3001"];
const log = (obj) => fs.appendFileSync(new URL("assistant-requests.jsonl", dir), JSON.stringify({ at: new Date().toISOString(), ...obj }) + "\n");
const memory = new Map(); // session_id -> messages (like Simple Memory)

// ---- The user's (with the two Stage B changes of ADR-40: is_overdue from the app, full invalid-scope branch)
// The user's "Filter Operational Data" code node; only `data` and the name now come from the app ----
function filterOperational(data, q, today, source) {
  const normalize = v => String(v ?? '').replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,'').trim().replace(/^מכרז\s+/, '').trim();
  function classify(t,today) {
   const done=t.status==='הושלמה';
   const valid=typeof t.due_date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(t.due_date) && !isNaN(Date.parse(t.due_date)) && new Date(t.due_date).toISOString().slice(0,10)===t.due_date;
   return {...t,is_done:done,is_overdue:!done && t.is_overdue===true};
  }
  function run(q,today) {
   const scope=String(q.scope??'').trim().toLowerCase();
   const name=normalize(q.tender_name);
   const base={source,as_of:today,scope};
   if (!['single','all'].includes(scope) || (scope==='single'&&!name)) return {...base,found:false,message:'יש לציין היקף ושם מכרז תקינים',tenders:[],overdue_tasks:[],open_tasks:[],completed_tasks:[]};
   const tenders=data.filter(t=>scope==='all'||normalize(t.tender_name)===name).map(t=>({...t,tasks:t.tasks.map(x=>classify(x,today))}));
   const tasks=tenders.flatMap(t=>t.tasks.map(x=>({...x,tender_name:t.tender_name})));
   return {...base,found:tenders.length>0,message:tenders.length?'':'לא נמצא מידע עבור המכרז המבוקש',tenders,overdue_tasks:tasks.filter(t=>t.is_overdue),open_tasks:tasks.filter(t=>!t.is_done),completed_tasks:tasks.filter(t=>t.is_done)};
  }
  return run(q,today);
}

async function callTool(body, tool, input) {
  const res = await fetch(`${body.app_origin}/api/assistant/tools/${tool}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-webhook-secret": SECRET, authorization: `Bearer ${body.tool_token}` },
    body: JSON.stringify(input),
  });
  const json = await res.json().catch(() => null);
  log({ kind: "tool", tool, input, status: res.status, response: json });
  if (!res.ok) throw new Error(`tool ${res.status}`);
  return json;
}

// The fake model: picks a tool by keywords, the way the system prompt tells Gemini to
async function fakeAgent(body) {
  const q = body.message;
  const history = memory.get(body.session_id) ?? [];
  const tenderName = body.context?.tender_ref ?? (q.match(/מכרז [A-Z0-9]{3,8}/)?.[0]) ?? (q.match(/על (\S+)$/)?.[1]);
  if (/שנה|תשנה|סמן|מחק/.test(q)) return { reply: "אין לי אפשרות לבצע שינויים במערכת. אפשר לעשות זאת במסך המכרז.", source_ids: [] };
  if (/מה שאלתי|שאלה קודמת/.test(q)) {
    const prev = history.filter((m) => m.role === "user").at(-1);
    return { reply: prev ? `שאלת: ${prev.text}` : "זו השאלה הראשונה בשיחה הזו.", source_ids: [] };
  }
  if (/משימ|איחור|אחראי|סטטוס/.test(q)) {
    const scope = tenderName ? "single" : "all";
    const data = await callTool(body, "operational", { tender_name: tenderName ?? "", scope });
    const today = body.today;
    const r = filterOperational(data.tenders, { scope, tender_name: data.resolved_tender_name ?? tenderName }, today, data.source);
    if (!r.found) return { reply: r.message, source_ids: [] };
    const sample = r.overdue_tasks[0];
    return {
      reply: `נמצאו ${r.overdue_tasks.length} משימות באיחור, ${r.open_tasks.length} פתוחות ו-${r.completed_tasks.length} שהושלמו.` +
        (sample ? `\nלמשל: ${sample.task} (${sample.tender_name}, אחראי: ${sample.assigned_to ?? "לא שויך"}).` : ""),
      source_ids: [],
    };
  }
  const a = await callTool(body, "tender-analysis", { tender_name: tenderName ?? "" });
  if (!a.found) return { reply: a.message, source_ids: [] };
  if (/אין בניתוח|חתול/.test(q)) return { reply: "לא נמצא בניתוח של " + a.tender_name + ".", source_ids: [] };
  const issue = a.issues[0];
  return {
    reply: `ב${a.tender_name} מועד ההגשה הוא ${a.submission_deadline ?? "לא ידוע"}. סעיף בעייתי לדוגמה: ${issue?.title ?? "אין"}.` +
      (a.tasks.find((t) => t.assigned_to) ? ` אחראי על משימה: ${a.tasks.find((t) => t.assigned_to).assigned_to}.` : ""),
    // Two real ids, one repeated, and one invented id that the app must drop
    source_ids: [...(issue?.source_ids ?? []).slice(0, 1), ...(a.deadlines[0]?.source_ids ?? []).slice(0, 1), ...(issue?.source_ids ?? []).slice(0, 1), "dAAAAAAAAAAAAAAAAAAAAAA0.AAAAAAAAAAAA"],
  };
}

http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    const mode = fs.existsSync(new URL("assistant-mode.txt", dir)) ? fs.readFileSync(new URL("assistant-mode.txt", dir), "utf8").trim() : "ok";
    let body = null;
    try { body = JSON.parse(raw); } catch {}
    log({ kind: "webhook", mode, secretOk: req.headers["x-webhook-secret"] === SECRET, body });
    if (req.headers["x-webhook-secret"] !== SECRET) { res.writeHead(403); return res.end("Authorization data is wrong!"); }
    if (body?.action === "reset") { memory.delete(body.session_id); return json(200, { success: true }); }
    if (mode === "quota") return json(200, { success: false, error_code: "quota" });
    if (mode === "fail") return json(500, { message: "Error in workflow" });
    if (mode === "notjson") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("Workflow was started"); }
    if (mode === "badshape") return json(200, { success: true, output: "no reply field" });
    if (mode === "slow") return setTimeout(() => json(200, { success: true, reply: "late", source_ids: [] }), 70000);
    const origin = mode === "badorigin" ? "https://evil.example.com" : body?.app_origin;
    if (!ALLOWED_ORIGINS.includes(origin)) { log({ kind: "blocked-origin", origin }); return json(200, { success: false, error_code: "tool_error" }); }
    try {
      const out = await fakeAgent(body);
      const history = memory.get(body.session_id) ?? [];
      history.push({ role: "user", text: body.message }, { role: "ai", text: out.reply });
      memory.set(body.session_id, history.slice(-20));
      return json(200, { success: true, ...out });
    } catch (e) {
      return json(200, { success: false, error_code: "tool_error" });
    }
  });
}).listen(4102, () => console.log("assistant mock ready on 4102"));
