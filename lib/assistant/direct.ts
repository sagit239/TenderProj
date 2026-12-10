import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEADLINE_TYPE_LABELS, formatDue, formatSourceRef, isOverdue } from "@/lib/analysis";
import { ACTIVE_STATUSES, departmentLabel, listForStatus, statusLabel, tenderHref } from "@/lib/tenders";
import type { DeadlineType, Department, SourceRef, TenderStatus } from "@/lib/types";
import { israelDate } from "@/lib/assistant/data";
import type { DirectIntent, Period, TaskState } from "@/lib/assistant/intent";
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

const tenderLink = (t: Tender, tab?: string, label = t.name): AnswerSource => ({
  label,
  href: tenderHref(t.id, listForStatus(t.status), tab),
});

// From today (Israel date) up to and including the last day of the period
function inPeriod(iso: string | null, period: Period, now: number) {
  const date = israelDate(iso);
  if (!date) return false;
  const today = israelDate(new Date(now).toISOString())!;
  const last = israelDate(new Date(now + period.days * 86_400_000).toISOString())!;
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
  if (intent.state === "overdue") rows = rows.filter((t) => isOverdue(t, now));
  if (intent.state === "open") rows = rows.filter((t) => !t.is_done);
  if (intent.state === "done") rows = rows.filter((t) => t.is_done);
  if (intent.period) {
    const period = intent.period;
    rows = rows.filter((t) => !t.is_done && inPeriod(t.due_at, period, now));
  }

  // The description, in plural ("נמצאו 3 משימות פתוחות...") or singular ("נמצאה משימה אחת פתוחה...")
  const describe = (one: boolean) =>
    [
      STATE_WORDS[intent.state][one ? 1 : 0],
      member ? `${one ? "שמשויכת" : "שמשויכות"} ל${member.name}` : "",
      intent.period ? `עם מועד ${intent.period.label}` : "",
      scopeText(single, intent.allStatuses),
    ]
      .filter(Boolean)
      .join(" ");

  if (!rows.length) return { reply: `לא נמצאו משימות ${describe(false)}.`, sources: single ? [tenderLink(single, "tasks", `${single.name} · משימות`)] : [] };

  const head = rows.length === 1 ? `נמצאה משימה אחת ${describe(true)}:` : `נמצאו ${rows.length} משימות ${describe(false)}:`;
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
  const linked = [...new Set(rows.map((t) => t.tender_id))].slice(0, MAX_LINKS).map((id) => {
    const t = byId.get(id)!;
    return tenderLink(t, "tasks", `${t.name} · משימות`);
  });
  return { reply: `${head}\n${lines(items)}`, sources: linked };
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
    const { data: found, error } = await query;
    if (error) throw new Error("Could not load deadlines");
    rows = (found ?? []) as DeadlineRow[];
  }
  // Coming dates only: from now on, and within the period when one was asked
  rows = rows.filter((d) => new Date(d.due_at).getTime() >= now || israelDate(d.due_at) === israelDate(new Date(now).toISOString()));
  if (intent.period) {
    const period = intent.period;
    rows = rows.filter((d) => inPeriod(d.due_at, period, now));
  }
  const what = `${intent.submissionOnly ? "מועדי הגשה" : "מועדים"} קרובים${intent.period ? ` ${intent.period.label}` : ""} ${scopeText(single, intent.allStatuses)}`;
  if (!rows.length) return { reply: `לא נמצאו ${what}.`, sources: [] };
  const items = rows.map(
    (d) =>
      `• ${formatDue(d.due_at, d.has_time)} — ${d.title} (${DEADLINE_TYPE_LABELS[d.type] ?? d.type})${single ? "" : ` — ${byId.get(d.tender_id)!.name}`}`,
  );
  const rest = `${intent.period ? ` ${intent.period.label}` : " קרוב"} ${scopeText(single, intent.allStatuses)}`;
  const head = rows.length === 1 ? `נמצא ${intent.submissionOnly ? "מועד הגשה אחד" : "מועד אחד"}${rest}` : `נמצאו ${rows.length} ${what}`;
  return { reply: `${head}:\n${lines(items)}`, sources: sourcesOfDeadlines(rows.slice(0, MAX_LINKS), byId) };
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
  }
}
