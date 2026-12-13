import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEADLINE_TYPE_LABELS, formatDue, formatSourceRef, ISSUE_CATEGORY_LABELS, isOverdue } from "@/lib/analysis";
import { ACTIVE_STATUSES, departmentLabel, listForStatus, statusLabel, tenderHref } from "@/lib/tenders";
import type { DeadlineType, Department, IssueCategory, SourceRef, TenderStatus } from "@/lib/types";
import { israelDate } from "@/lib/assistant/data";
import { NO_AI_REPLY, type DirectIntent, type Period, type TaskState, type Topic } from "@/lib/assistant/intent";
import type { AnswerSource } from "@/lib/assistant/sources";

// Answers to operational questions straight from the database (ADR-42): no model, no n8n.
// The same rules as the screens: "overdue" is isOverdue from lib/analysis, and across all tenders
// only the active ones count, like the dashboard. Each answer says what it covers, and says so
// plainly when nothing was found. Read with the user's own client; only SELECT.

type Tender = { id: string; name: string; status: TenderStatus; department: Department };
type Member = { id: string; name: string };
export type DirectData = { tenders: Tender[]; members: Member[] };
export type DirectAnswer = { reply: string; sources: AnswerSource[] };

const MAX_LINES = 25;
const MAX_LINKS = 5;

type TaskRow = {
  id: string;
  tender_id: string;
  title: string;
  due_at: string | null;
  has_time: boolean;
  is_done: boolean;
  task_assignees: { team_member_id: string }[];
};
type DeadlineRow = {
  id: string;
  tender_id: string;
  type: DeadlineType;
  title: string;
  due_at: string;
  has_time: boolean;
  source_refs: SourceRef[] | null;
};

const STATE_WORDS: Record<TaskState, [string, string]> = {
  overdue: ["באיחור", "באיחור"],
  open: ["פתוחות", "פתוחה"],
  done: ["שהושלמו", "שהושלמה"],
  all: ["", ""],
};

function lines(items: string[]) {
  const shown = items.slice(0, MAX_LINES);
  const more = items.length - shown.length;
  return shown.join("\n") + (more > 0 ? `\nועוד ${more} שלא מוצגות כאן.` : "");
}

// ---- The words of the question in stored texts (ADR-45) ----
// A word as asked, without glued prefix letters, and without a plural ending ("ערבויות" → "ערבו")
// Final letters as regular ones, so "תקנים" finds "תקן"
const FINALS: Record<string, string> = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };
const plain = (s: string) => s.replace(/[ךםןףץ]/g, (c) => FINALS[c]).toLowerCase();
function stems(word: string): string[] {
  word = plain(word);
  const out = [word];
  const pre = word.match(/^[ובכלמשה]{1,2}(.{3,})$/);
  if (pre) out.push(pre[1]);
  const one = word.match(/^[ובכלמשה](.{3,})$/);
  if (one) out.push(one[1]);
  for (const w of [...out]) {
    // Endings, after the final letters were made regular ("ים" is now "ימ"); "הדרכה" / "הדרכת"
    const end = w.match(/^(.{4,}?)יות$/) ?? w.match(/^(.{3,}?)(?:ימ|ות)$/) ?? w.match(/^(.{4,})[הת]$/);
    if (end) out.push(end[1]);
  }
  return [...new Set(out)];
}
// The asked words that appear in the text
const wordsIn = (text: string, words: string[]) => {
  const t = plain(text);
  return words.filter((w) => stems(w).some((v) => t.includes(v)));
};
const quoteWords = (words: string[]) => words.map((w) => `"${w}"`).join(", ");

// Only the rows that mention the most asked words; all rows when none mentions any
function byWords<T>(rows: T[], text: (r: T) => string, words: string[] | undefined): { rows: T[]; matched: string[] } {
  if (!words?.length || !rows.length) return { rows, matched: [] };
  const scored = rows.map((r) => ({ r, hit: wordsIn(text(r), words) }));
  const best = Math.max(...scored.map((x) => x.hit.length));
  if (!best) return { rows, matched: [] };
  const kept = scored.filter((x) => x.hit.length === best);
  return { rows: kept.map((x) => x.r), matched: [...new Set(kept.flatMap((x) => x.hit))] };
}

const tenderLink = (t: Tender, tab?: string, label = t.name): AnswerSource => ({
  label,
  href: tenderHref(t.id, listForStatus(t.status), tab),
});

// From today (Israel date) up to and including the last day of the period
function inPeriod(iso: string | null, period: Period, now: number) {
  const date = israelDate(iso);
  if (!date) return false;
  const today = israelDate(new Date(now).toISOString())!;
  if (period.date) return date === (period.date.startsWith("0000") ? today.slice(0, 4) + period.date.slice(4) : period.date);
  if (period.past) return new Date(iso!).getTime() < now;
  if (period.month === "whole") return date.slice(0, 7) === today.slice(0, 7);
  if (period.month === "last") {
    const [y, m] = today.split("-").map(Number);
    return date.slice(0, 7) === (m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`);
  }
  // "עד סוף החודש": up to the last day of this month (dates are YYYY-MM-DD, so "-31" is after every day)
  const last = period.month ? `${today.slice(0, 7)}-31` : israelDate(new Date(now + period.days * 86_400_000).toISOString())!;
  return date >= today && date <= last;
}

function scopeText(tender: Tender | null, allStatuses: boolean) {
  if (tender) return `ב${tender.name}`;
  return allStatuses ? "בכל המכרזים" : "במכרזים הפעילים (בבדיקה, ניגשים – בהכנה)";
}

function scopeTenders(data: DirectData, tenderId: string | null, allStatuses: boolean) {
  if (tenderId) return data.tenders.filter((t) => t.id === tenderId);
  return allStatuses ? data.tenders : data.tenders.filter((t) => ACTIVE_STATUSES.includes(t.status));
}

async function submissionDeadlines(db: SupabaseClient, ids: string[]) {
  if (!ids.length) return [] as DeadlineRow[];
  const { data, error } = await db
    .from("deadlines")
    .select("id, tender_id, type, title, due_at, has_time, source_refs")
    .in("tender_id", ids)
    .eq("type", "submission")
    .order("due_at");
  if (error) throw new Error("Could not load deadlines");
  return (data ?? []) as DeadlineRow[];
}

const sourcesOfDeadlines = (rows: DeadlineRow[], tenders: Map<string, Tender>): AnswerSource[] =>
  rows.flatMap((d) => {
    const t = tenders.get(d.tender_id)!;
    return (d.source_refs ?? []).slice(0, 1).map((ref) => ({
      label: formatSourceRef(ref),
      href: `${tenderHref(t.id, listForStatus(t.status), "timeline")}#item-${d.id}`,
    }));
  });

async function tasksAnswer(db: SupabaseClient, data: DirectData, intent: Extract<DirectIntent, { kind: "tasks" }>, now: number) {
  const tenders = scopeTenders(data, intent.tenderId, intent.allStatuses);
  const single = intent.tenderId ? tenders[0] ?? null : null;
  const member = intent.memberId ? data.members.find((m) => m.id === intent.memberId) ?? null : null;
  const byId = new Map(tenders.map((t) => [t.id, t]));
  const names = new Map(data.members.map((m) => [m.id, m.name]));

  let rows: TaskRow[] = [];
  if (tenders.length) {
    const { data: found, error } = await db
      .from("tasks")
      .select("id, tender_id, title, due_at, has_time, is_done, task_assignees(team_member_id)")
      .in("tender_id", tenders.map((t) => t.id))
      .order("due_at", { nullsFirst: false })
      .order("sort_order");
    if (error) throw new Error("Could not load tasks");
    rows = (found ?? []) as TaskRow[];
  }
  if (member) rows = rows.filter((t) => t.task_assignees.some((a) => a.team_member_id === member.id));
  if (intent.unassigned) rows = rows.filter((t) => !t.task_assignees.length);
  if (intent.state === "overdue") rows = rows.filter((t) => isOverdue(t, now));
  if (intent.state === "open") rows = rows.filter((t) => !t.is_done);
  if (intent.state === "done") rows = rows.filter((t) => t.is_done);
  if (intent.period) {
    const period = intent.period;
    rows = rows.filter((t) => !t.is_done && inPeriod(t.due_at, period, now));
  }
  // "מי מטפל בערבות?": the tasks that mention the asked words, when any does
  const picked = byWords(rows, (t) => t.title, intent.words);
  const missed = intent.words?.length && !picked.matched.length ? `לא נמצאה משימה שמזכירה ${quoteWords(intent.words)}. ` : "";
  rows = picked.rows;

  // The description, in plural ("נמצאו 3 משימות פתוחות...") or singular ("נמצאה משימה אחת פתוחה...")
  const describe = (one: boolean) =>
    [
      STATE_WORDS[intent.state][one ? 1 : 0],
      picked.matched.length ? `${one ? "שמזכירה" : "שמזכירות"} ${quoteWords(picked.matched)}` : "",
      member ? `${one ? "שמשויכת" : "שמשויכות"} ל${member.name}` : "",
      intent.unassigned ? "ללא אחראי" : "",
      intent.period ? `עם מועד ${intent.period.label}` : "",
      scopeText(single, intent.allStatuses),
    ]
      .filter(Boolean)
      .join(" ");

  if (!rows.length) return { reply: `${missed}לא נמצאו משימות ${describe(false)}.`, sources: single ? [tenderLink(single, "tasks", `${single.name} · משימות`)] : [] };

  if (intent.byAssignee) return { reply: missed + byAssigneeReply(rows, names, describe(false), single, byId), sources: single ? [tenderLink(single, "tasks", `${single.name} · משימות`)] : linkedOf(rows, byId) };

  const head = missed + (rows.length === 1 ? `נמצאה משימה אחת ${describe(true)}:` : `נמצאו ${rows.length} משימות ${describe(false)}:`);
  const items = rows.map((t) => {
    const who = t.task_assignees.map((a) => names.get(a.team_member_id)).filter(Boolean);
    const state = t.is_done ? "הושלמה" : isOverdue(t, now) ? "באיחור" : "פתוחה";
    return [
      `• ${t.title}`,
      single ? "" : ` — ${byId.get(t.tender_id)!.name}`,
      ` · מועד: ${t.due_at ? formatDue(t.due_at, t.has_time) : "ללא מועד"}`,
      member ? "" : ` · אחראים: ${who.length ? who.join(", ") : "ללא אחראי"}`,
      intent.state === "all" ? ` · ${state}` : "",
    ].join("");
  });
  return { reply: `${head}\n${lines(items)}`, sources: linkedOf(rows, byId) };
}

function linkedOf(rows: TaskRow[], byId: Map<string, Tender>) {
  return [...new Set(rows.map((t) => t.tender_id))].slice(0, MAX_LINKS).map((id) => {
    const t = byId.get(id)!;
    return tenderLink(t, "tasks", `${t.name} · משימות`);
  });
}

// "מי מטפל במשימות הפתוחות?": each assignee with the number of tasks and their titles, and the
// tasks with no one assigned last. A task with two assignees is counted for each of them.
function byAssigneeReply(rows: TaskRow[], names: Map<string, string>, description: string, single: Tender | null, byId: Map<string, Tender>) {
  const groups = new Map<string, TaskRow[]>();
  const none: TaskRow[] = [];
  for (const t of rows) {
    const ids = t.task_assignees.map((a) => a.team_member_id).filter((id) => names.has(id));
    if (!ids.length) none.push(t);
    for (const id of ids) groups.set(id, [...(groups.get(id) ?? []), t]);
  }
  const title = (t: TaskRow) => (single ? t.title : `${t.title} (${byId.get(t.tender_id)!.name})`);
  const line = (who: string, list: TaskRow[]) => {
    const shown = list.slice(0, 3).map(title).join("; ");
    const more = list.length > 3 ? ` ועוד ${list.length - 3}` : "";
    return `• ${who} — ${list.length === 1 ? "משימה אחת" : `${list.length} משימות`}: ${shown}${more}`;
  };
  const items = [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([id, list]) => line(names.get(id)!, list));
  if (none.length) items.push(line("ללא אחראי", none));
  return `חלוקה לפי אחראים של ${rows.length} משימות ${description}:\n${items.join("\n")}`;
}

async function statusAnswer(db: SupabaseClient, data: DirectData, tenderId: string | null) {
  const tenders = tenderId ? data.tenders.filter((t) => t.id === tenderId) : data.tenders;
  if (!tenders.length) return { reply: "לא נמצאו מכרזים.", sources: [] };
  const submission = await submissionDeadlines(db, tenders.map((t) => t.id));
  const first = new Map<string, DeadlineRow>();
  for (const d of submission) if (!first.has(d.tender_id)) first.set(d.tender_id, d);
  const due = (t: Tender) => {
    const d = first.get(t.id);
    return d ? formatDue(d.due_at, d.has_time) : "אין מועד הגשה בניתוח";
  };
  if (tenderId) {
    const t = tenders[0];
    return {
      reply: `הסטטוס של ${t.name}: ${statusLabel(t.status)}.\nמחלקה: ${departmentLabel(t.department)}. מועד הגשה: ${due(t)}.`,
      sources: [tenderLink(t)],
    };
  }
  return {
    reply: `הסטטוס של כל ${tenders.length} המכרזים:\n${lines(tenders.map((t) => `• ${t.name} — ${statusLabel(t.status)} · הגשה: ${due(t)}`))}`,
    sources: [],
  };
}

async function submissionAnswer(db: SupabaseClient, data: DirectData, tenderId: string) {
  const t = data.tenders.find((x) => x.id === tenderId)!;
  const rows = await submissionDeadlines(db, [t.id]);
  if (!rows.length) return { reply: `לא נמצא מועד הגשה בניתוח של ${t.name}.`, sources: [tenderLink(t, "timeline", `${t.name} · לוח זמנים`)] };
  const { data: conflicts } = await db
    .from("issues")
    .select("title")
    .eq("tender_id", t.id)
    .eq("category", "contradictions");
  const dates = rows.map((d) => `• ${formatDue(d.due_at, d.has_time)} — ${d.title}`);
  const reply =
    rows.length === 1
      ? `מועד ההגשה של ${t.name}: ${formatDue(rows[0].due_at, rows[0].has_time)}.`
      : `בניתוח של ${t.name} יש ${rows.length} מועדי הגשה:\n${dates.join("\n")}`;
  const note = (conflicts ?? []).length
    ? `\nלתשומת לב: בסעיפים הבעייתיים יש סתירה שכדאי לבדוק: ${(conflicts as { title: string }[]).map((c) => c.title).join("; ")}.`
    : "";
  return { reply: reply + note, sources: sourcesOfDeadlines(rows, new Map([[t.id, t]])) };
}

async function deadlinesAnswer(db: SupabaseClient, data: DirectData, intent: Extract<DirectIntent, { kind: "deadlines" }>, now: number) {
  const tenders = scopeTenders(data, intent.tenderId, intent.allStatuses);
  const single = intent.tenderId ? tenders[0] ?? null : null;
  const byId = new Map(tenders.map((t) => [t.id, t]));
  let rows: DeadlineRow[] = [];
  if (tenders.length) {
    let query = db
      .from("deadlines")
      .select("id, tender_id, type, title, due_at, has_time, source_refs")
      .in("tender_id", tenders.map((t) => t.id))
      .order("due_at");
    if (intent.submissionOnly) query = query.eq("type", "submission");
    if (intent.dtype) query = query.eq("type", intent.dtype);
    const { data: found, error } = await query;
    if (error) throw new Error("Could not load deadlines");
    rows = (found ?? []) as DeadlineRow[];
  }
  if (intent.dtype) return datedAnswer(rows, intent.dtype, single, byId, intent.allStatuses, now);
  // Coming dates only (from now on), unless a day, the whole month or past dates were asked
  const p = intent.period;
  const coming = !(p?.date || p?.past || p?.month === "whole" || p?.month === "last");
  if (coming) rows = rows.filter((d) => new Date(d.due_at).getTime() >= now || israelDate(d.due_at) === israelDate(new Date(now).toISOString()));
  if (p) rows = rows.filter((d) => inPeriod(d.due_at, p, now));
  const what = `${intent.submissionOnly ? "מועדי הגשה" : "מועדים"}${coming ? " קרובים" : ""}${p ? ` ${p.label}` : ""} ${scopeText(single, intent.allStatuses)}`;
  if (!rows.length) return { reply: `לא נמצאו ${what}.`, sources: [] };
  const items = rows.map(
    (d) =>
      `• ${formatDue(d.due_at, d.has_time)} — ${d.title} (${DEADLINE_TYPE_LABELS[d.type] ?? d.type})${single ? "" : ` — ${byId.get(d.tender_id)!.name}`}${passedNote(d, byId, now)}`,
  );
  const rest = `${p ? ` ${p.label}` : " קרוב"} ${scopeText(single, intent.allStatuses)}`;
  const head = rows.length === 1 ? `נמצא ${intent.submissionOnly ? "מועד הגשה אחד" : "מועד אחד"}${rest}` : `נמצאו ${rows.length} ${what}`;
  return { reply: `${head}:\n${lines(items)}`, sources: sourcesOfDeadlines(rows.slice(0, MAX_LINKS), byId) };
}

// A date that passed while its tender is still active (reviewing or preparing): said so
function passedNote(d: DeadlineRow, byId: Map<string, Tender>, now: number) {
  if (new Date(d.due_at).getTime() >= now) return "";
  const t = byId.get(d.tender_id);
  return t && ACTIVE_STATUSES.includes(t.status) ? ` · המועד עבר, והמכרז עדיין בסטטוס ${statusLabel(t.status)}` : " · המועד עבר";
}

async function tendersAnswer(db: SupabaseClient, data: DirectData, intent: Extract<DirectIntent, { kind: "tenders" }>) {
  const tenders = intent.statuses ? data.tenders.filter((t) => intent.statuses!.includes(t.status)) : data.tenders;
  const what = intent.statuses ? `מכרזים ${intent.label}` : "מכרזים";
  if (!tenders.length) return { reply: `לא נמצאו ${what}.`, sources: [] };
  const submission = await submissionDeadlines(db, tenders.map((t) => t.id));
  const first = new Map<string, DeadlineRow>();
  for (const d of submission) if (!first.has(d.tender_id)) first.set(d.tender_id, d);
  const items = tenders.map((t) => {
    const d = first.get(t.id);
    return `• ${t.name} — ${statusLabel(t.status)} · הגשה: ${d ? formatDue(d.due_at, d.has_time) : "אין מועד בניתוח"}`;
  });
  return {
    reply: `${tenders.length === 1 ? "נמצא מכרז אחד" : `נמצאו ${tenders.length} ${what}`}:\n${lines(items)}`,
    sources: tenders.slice(0, MAX_LINKS).map((t) => tenderLink(t)),
  };
}

// One kind of date ("מתי שאלות ההבהרה"): all dates of that kind, past ones marked, so that a
// date that passed is not reported as missing
function datedAnswer(rows: DeadlineRow[], dtype: DeadlineType, single: Tender | null, byId: Map<string, Tender>, allStatuses: boolean, now: number) {
  const label = DEADLINE_TYPE_LABELS[dtype] ?? dtype;
  const where = scopeText(single, allStatuses);
  if (!rows.length) {
    return {
      reply: single
        ? `בלוח הזמנים של ${single.name} אין מועד מסוג "${label}".`
        : `לא נמצאו מועדים מסוג "${label}" ${where}.`,
      sources: single ? [tenderLink(single, "timeline", `${single.name} · לוח זמנים`)] : [],
    };
  }
  const passed = (d: DeadlineRow) => new Date(d.due_at).getTime() < now && israelDate(d.due_at) !== israelDate(new Date(now).toISOString());
  const line = (d: DeadlineRow) =>
    `${formatDue(d.due_at, d.has_time)}${d.title && d.title !== label ? ` — ${d.title}` : ""}${single ? "" : ` — ${byId.get(d.tender_id)!.name}`}${passed(d) ? " (המועד עבר)" : ""}`;
  const reply =
    single && rows.length === 1
      ? `${label} ב${single.name}: ${line(rows[0])}.`
      : `מועדי "${label}" ${where}:\n${lines(rows.map((d) => `• ${line(d)}`))}`;
  const links = sourcesOfDeadlines(rows.slice(0, MAX_LINKS), byId);
  return { reply, sources: links.length ? links : single ? [tenderLink(single, "timeline", `${single.name} · לוח זמנים`)] : [] };
}

// ---- The stored analysis, without AI (ADR-45) ----
// Only what the analysis saved: the requirements summary and the issues with their explanation
// and suggested clarification question. Nothing is concluded or summed up. A requirement is shown
// for a category only when its text names it (for example "ערבות" for guarantees).
const TOPIC_PLACES: Record<Topic, { label: string; categories: IssueCategory[] | null; words: RegExp | null }> = {
  // The analysis lists the main threshold conditions inside the requirements summary, without a
  // mark; the requirements shown here are those whose text names a typical kind (ADR-45)
  threshold: { label: "תנאי סף", categories: ["threshold"], words: /תנאי\s*ה?סף|(?:^|\s)סף|ניסיון|נסיון|מחזור|רישיון|רשיון|רישוי|הסמכ|אישור\s+אמ|אמ"ר|אמ״ר|ISO|תקן|ת"י|ת״י|רשום\s+ב|רישום\s+ב|ותק|עוסק\s+מורשה/i },
  guarantees: { label: "ערבויות", categories: ["guarantees"], words: /ערבו/ },
  insurance: { label: "ביטוח", categories: ["insurance"], words: /ביטוח/ },
  penalties: { label: "קנסות ופיצויים", categories: ["penalties"], words: /קנס|פיצוי/ },
  liability: { label: "אחריות ושיפוי", categories: ["liability"], words: /שיפוי|אחריות/ },
  payment_terms: { label: "תנאי תשלום", categories: ["payment_terms"], words: /תשלום|שוטף/ },
  one_sided: { label: "סעיפים חד-צדדיים", categories: ["one_sided"], words: null },
  contradictions: { label: "סתירות בין מסמכים", categories: ["contradictions"], words: null },
  issues: { label: "סעיפים בעייתיים", categories: null, words: null },
  questions: { label: "שאלות הבהרה מוצעות", categories: null, words: null },
  requirements: { label: "דרישות", categories: [], words: /.*/ },
};

type ReqRow = { id: string; tender_id: string; text: string; source_refs: SourceRef[] | null };
type IssueRow = {
  id: string;
  tender_id: string;
  category: IssueCategory;
  title: string;
  explanation: string;
  suggested_question: string | null;
  source_refs: SourceRef[] | null;
};

const refText = (refs: SourceRef[] | null) => (refs?.length ? ` (מקור: ${formatSourceRef(refs[0])})` : "");

async function contentAnswer(db: SupabaseClient, data: DirectData, intent: Extract<DirectIntent, { kind: "content" }>) {
  const place = TOPIC_PLACES[intent.topic];
  const tenders = scopeTenders(data, intent.tenderId, intent.allStatuses);
  const single = intent.tenderId ? tenders[0] ?? null : null;
  const byId = new Map(tenders.map((t) => [t.id, t]));
  const ids = tenders.map((t) => t.id);
  if (!ids.length) return { reply: "לא נמצאו מכרזים.", sources: [] };

  const wantReqs = place.words !== null;
  const wantIssues = place.categories === null || place.categories.length > 0;
  const [reqs, issues, analyzed] = await Promise.all([
    wantReqs
      ? db.from("requirements").select("id, tender_id, text, source_refs").in("tender_id", ids).order("sort_order")
      : Promise.resolve({ data: [], error: null }),
    wantIssues
      ? db
          .from("issues")
          .select("id, tender_id, category, title, explanation, suggested_question, source_refs")
          .in("tender_id", ids)
          .order("sort_order")
      : Promise.resolve({ data: [], error: null }),
    db.from("tenders").select("id, analysis_status").in("id", ids),
  ]);
  if (reqs.error || issues.error || analyzed.error) throw new Error("Could not load the analysis");

  let reqRows = wantReqs ? ((reqs.data ?? []) as ReqRow[]).filter((r) => place.words!.test(r.text)) : [];
  let issueRows = (issues.data ?? []) as IssueRow[];
  if (place.categories) issueRows = issueRows.filter((i) => place.categories!.includes(i.category));
  if (intent.topic === "questions") issueRows = issueRows.filter((i) => i.suggested_question?.trim());
  // "מה המחזור הכספי הנדרש?": only the items that mention the asked words, when any does
  let matched: string[] = [];
  if (single && (intent.topic === "requirements" || intent.topic === "issues")) {
    const r = byWords(reqRows, (x) => x.text, intent.words);
    const i = byWords(issueRows, (x) => `${x.title} ${x.explanation}`, intent.words);
    reqRows = r.rows;
    issueRows = i.rows;
    matched = [...new Set([...r.matched, ...i.matched])];
  }

  const tab = intent.topic === "requirements" ? "summary" : "issues";
  const tabLabel = tab === "summary" ? "סיכום דרישות" : "סעיפים בעייתיים";
  const notDone = ((analyzed.data ?? []) as { id: string; analysis_status: string }[]).filter((t) => t.analysis_status !== "done");

  if (single) {
    if (!reqRows.length && !issueRows.length) {
      const reply =
        notDone.length && notDone[0].id === single.id
          ? `${single.name} עדיין לא נותח, ולכן אין בו מידע על ${place.label}.`
          : `בניתוח השמור של ${single.name} אין פריטים בנושא ${place.label}.${place.words && intent.topic !== "requirements" ? " ייתכן שהנושא מופיע בניסוח אחר בלשונית \"סיכום דרישות\"." : ""}`;
      return { reply, sources: [tenderLink(single, tab, `${single.name} · ${tabLabel}`)] };
    }
    const out: string[] = [];
    if (intent.topic === "questions") {
      out.push(`שאלות הבהרה מוצעות ב${single.name}, מתוך הסעיפים הבעייתיים:`);
      out.push(...issueRows.map((i) => `• ${i.suggested_question!.trim()} (בנושא: ${i.title})`));
      const { data: due } = await db
        .from("deadlines")
        .select("due_at, has_time")
        .eq("tender_id", single.id)
        .eq("type", "clarification_questions")
        .order("due_at")
        .limit(1);
      const d = (due ?? [])[0] as { due_at: string; has_time: boolean } | undefined;
      if (d) out.push(`המועד האחרון להגשת שאלות הבהרה: ${formatDue(d.due_at, d.has_time)}.`);
    } else {
      out.push(
        matched.length
          ? `${place.label} ב${single.name} שמזכירים ${quoteWords(matched)}:`
          : intent.topic === "threshold" && reqRows.length
            ? `${place.label} ב${single.name}. מסיכום הדרישות מוצגות הדרישות שמזכירות תנאי סף, ניסיון, מחזור, רישיונות, אישורים או תקנים:`
            : `${place.label} ב${single.name}:`,
      );
      if (reqRows.length) {
        if (issueRows.length) out.push("מתוך סיכום הדרישות:");
        out.push(...reqRows.map((r) => `• ${r.text}${refText(r.source_refs)}`));
      }
      if (issueRows.length) {
        if (reqRows.length) out.push("מתוך הסעיפים הבעייתיים:");
        out.push(
          ...issueRows.map((i) => {
            const cat = place.categories?.length === 1 ? "" : `[${ISSUE_CATEGORY_LABELS[i.category] ?? i.category}] `;
            return `• ${cat}${i.title}${i.explanation ? ` — ${i.explanation}` : ""}${refText(i.source_refs)}`;
          }),
        );
      }
    }
    const items = [
      ...reqRows.map((r) => ({ id: r.id, tab: "summary", refs: r.source_refs })),
      ...issueRows.map((i) => ({ id: i.id, tab: "issues", refs: i.source_refs })),
    ];
    const links: AnswerSource[] = items.slice(0, MAX_LINKS).map((x) => ({
      label: x.refs?.length ? formatSourceRef(x.refs[0]) : `${single.name} · ${x.tab === "summary" ? "סיכום דרישות" : "סעיפים בעייתיים"}`,
      href: `${tenderHref(single.id, listForStatus(single.status), x.tab)}#item-${x.id}`,
    }));
    links.push(tenderLink(single, tab, `${single.name} · ${tabLabel}`));
    // The heading and its lines; beyond the limit the rest is in the tab
    const shown = out.slice(0, MAX_LINES + 3);
    const more = out.length - shown.length;
    return { reply: shown.join("\n") + (more > 0 ? `\nועוד ${more} שלא מוצגים כאן.` : ""), sources: links };
  }

  // Across tenders: the matching requirements and issues, tender by tender
  const fromReqs = reqRows.map((r) => ({ t: byId.get(r.tender_id)!, line: `• ${byId.get(r.tender_id)!.name}: ${r.text}` }));
  const rows = fromReqs.concat(issueRows.map((i) => {
    const t = byId.get(i.tender_id)!;
    const text = intent.topic === "questions" ? i.suggested_question!.trim() : `${i.title}${i.explanation ? ` — ${i.explanation}` : ""}`;
    return { t, line: `• ${t.name}: ${text}` };
  })).sort((a, b) => tenders.indexOf(a.t) - tenders.indexOf(b.t));
  const scope = scopeText(null, intent.allStatuses);
  if (!rows.length) return { reply: `בניתוח לא נמצא מידע על ${place.label} ${scope}.`, sources: [] };
  const linked = [...new Set(rows.map((r) => r.t))].slice(0, MAX_LINKS).map((t) => tenderLink(t, "issues", `${t.name} · סעיפים בעייתיים`));
  return { reply: `${place.label} ${scope}:\n${lines(rows.map((r) => r.line))}`, sources: linked };
}

// The AI path is off and no rule matched (ADR-45). With a tender and content words ("צריך תו
// תקן?"), the words are looked up in its stored analysis: the items that mention them, or a plain
// "not found in the analysis". Otherwise the "not understood" reply, with the tender's tabs.
export async function unknownAnswer(db: SupabaseClient, data: DirectData, tenderId: string | null, words: string[]): Promise<DirectAnswer> {
  const t = tenderId ? data.tenders.find((x) => x.id === tenderId) : undefined;
  if (!t) return { reply: NO_AI_REPLY, sources: [] };
  const tabs = [
    tenderLink(t, "summary", "סיכום דרישות"),
    tenderLink(t, "timeline", "לוח זמנים"),
    tenderLink(t, "tasks", "משימות"),
    tenderLink(t, "issues", "סעיפים בעייתיים"),
  ];
  if (!words.length) return { reply: `${NO_AI_REPLY}\nהמידע על ${t.name} נמצא גם בלשוניות של מסך המכרז:`, sources: tabs };

  const [reqs, issues, tasks, deadlines] = await Promise.all([
    db.from("requirements").select("id, text, source_refs").eq("tender_id", t.id).order("sort_order"),
    db.from("issues").select("id, title, explanation, source_refs").eq("tender_id", t.id).order("sort_order"),
    db.from("tasks").select("id, title").eq("tender_id", t.id).order("sort_order"),
    db.from("deadlines").select("id, title, due_at, has_time").eq("tender_id", t.id).order("due_at"),
  ]);
  if (reqs.error || issues.error || tasks.error || deadlines.error) throw new Error("Could not load the analysis");
  type Hit = { id: string; tab: string; kind: string; text: string; refs: SourceRef[] | null };
  const all: Hit[] = [
    ...((reqs.data ?? []) as { id: string; text: string; source_refs: SourceRef[] | null }[]).map((x) => ({ id: x.id, tab: "summary", kind: "דרישה", text: x.text, refs: x.source_refs })),
    ...((issues.data ?? []) as { id: string; title: string; explanation: string; source_refs: SourceRef[] | null }[]).map((x) => ({
      id: x.id, tab: "issues", kind: "סעיף בעייתי", text: `${x.title}${x.explanation ? ` — ${x.explanation}` : ""}`, refs: x.source_refs,
    })),
    ...((tasks.data ?? []) as { id: string; title: string }[]).map((x) => ({ id: x.id, tab: "tasks", kind: "משימה", text: x.title, refs: null })),
    ...((deadlines.data ?? []) as { id: string; title: string; due_at: string; has_time: boolean }[]).map((x) => ({
      id: x.id, tab: "timeline", kind: "מועד", text: `${x.title} — ${formatDue(x.due_at, x.has_time)}`, refs: null,
    })),
  ];
  const found = byWords(all, (x) => x.text, words);
  if (!found.matched.length) {
    return {
      reply: `בניתוח השמור של ${t.name} לא מצאתי פריטים שמזכירים ${quoteWords(words)}. אם התכוונת לשאלה אחרת, אפשר לשאול על תנאי סף, דרישות, סעיפים בעייתיים, מועדים או משימות.`,
      sources: tabs,
    };
  }
  const items = found.rows.map((x) => `• [${x.kind}] ${x.text}${refText(x.refs)}`);
  return {
    reply: `בניתוח השמור של ${t.name} מצאתי פריטים שמזכירים ${quoteWords(found.matched)}:\n${lines(items)}`,
    sources: found.rows.slice(0, MAX_LINKS).map((x) => ({
      label: x.refs?.length ? formatSourceRef(x.refs[0]) : `${t.name} · ${x.kind}`,
      href: `${tenderHref(t.id, listForStatus(t.status), x.tab)}#item-${x.id}`,
    })),
  };
}

export async function answerDirect(db: SupabaseClient, data: DirectData, intent: DirectIntent, now = Date.now()): Promise<DirectAnswer> {
  switch (intent.kind) {
    case "tasks":
      return tasksAnswer(db, data, intent, now);
    case "status":
      return statusAnswer(db, data, intent.tenderId);
    case "submission":
      return submissionAnswer(db, data, intent.tenderId);
    case "deadlines":
      return deadlinesAnswer(db, data, intent, now);
    case "tenders":
      return tendersAnswer(db, data, intent);
    case "content":
      return contentAnswer(db, data, intent);
  }
}
