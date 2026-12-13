import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DEADLINE_TYPE_LABELS, ISSUE_CATEGORY_LABELS, isOverdue } from "@/lib/analysis";
import { ACTIVE_STATUSES, departmentLabel, statusLabel } from "@/lib/tenders";
import type { Department, DeadlineType, IssueCategory, SourceRef, TenderStatus } from "@/lib/types";
import { normalizeName, PrivacyMap } from "@/lib/assistant/privacy";
import { sourceId, type SourceKind } from "@/lib/assistant/tokens";

// Read-only data layer behind the two assistant tools (ADR-39). Only SELECT with explicit
// column lists. Every text passes through the privacy layer, and only allow-listed fields
// leave. Not read at all: task details, team member e-mails and roles, reminders, proposals,
// and the files. The shapes follow what the existing n8n sub-workflows expect.

export const DATA_SOURCE = "מערכת Tender Manager";
export const NOT_FOUND_MESSAGE = "לא נמצא מידע עבור המכרז המבוקש";
export const AMBIGUOUS_MESSAGE = "נמצאו כמה מכרזים מתאימים. יש לבקש מהמשתמש לבחור מכרז אחד.";
export const NO_ANALYSIS_MESSAGE =
  "אין ניתוח שמור למכרז הזה. יש לומר זאת למשתמש, ולא להציג במקומו מידע של מכרז אחר.";

type TenderRow = {
  id: string;
  name: string;
  status: TenderStatus;
  department: Department;
  created_at: string;
  tender_number: string | null;
};
type Directory = { members: { id: string; name: string }[]; tenders: TenderRow[] };

// The names that the privacy layer must know about
export async function loadDirectory(db: SupabaseClient): Promise<Directory> {
  const [members, tenders] = await Promise.all([
    db.from("team_members").select("id, name"),
    db.from("tenders").select("id, name, status, department, created_at, tender_number").order("created_at"),
  ]);
  if (members.error || tenders.error) throw new Error("Could not load the assistant directory");
  return { members: members.data ?? [], tenders: (tenders.data ?? []) as TenderRow[] };
}

// Dummy-data mode: keeps only the approved tender ids whose name also starts with the demo prefix
// (both must match). No filter keeps every tender.
export function demoOnly(dir: Directory, filter: { prefix: string; ids: string[] } | null): Directory {
  if (!filter) return dir;
  const p = normalizeName(filter.prefix);
  const ids = new Set(filter.ids.map((id) => id.toLowerCase()));
  return { ...dir, tenders: dir.tenders.filter((t) => ids.has(t.id.toLowerCase()) && normalizeName(t.name).startsWith(p)) };
}

export function privacyMapFor(key: string, dir: Directory, blockedTerms: string[]) {
  return new PrivacyMap(key, dir.members, dir.tenders, blockedTerms);
}

// The date has passed (Israel calendar day before today)
const passed = (date: string | null, now: number) => (date ? date < israelDate(new Date(now).toISOString())! : false);

// General questions cover the active tenders only, as on the screens; a tender named on its own
// (scope "single") may also be in the archive (ADR-49)
export const activeOnly = (tenders: TenderRow[]) => tenders.filter((t) => ACTIVE_STATUSES.includes(t.status));

export type Nearest =
  | { kind: "found"; tenderId: string; date: string }
  | { kind: "none" }
  | { kind: "tie"; tenderIds: string[]; date: string };

// The active tender whose next submission deadline is the nearest from now. Picked here, in code,
// and not by the model. Two tenders on the same day: the user is asked which one (ADR-49).
export async function nearestSubmission(db: SupabaseClient, dir: Directory, now = Date.now()): Promise<Nearest> {
  const active = activeOnly(dir.tenders);
  if (!active.length) return { kind: "none" };
  const { data, error } = await db
    .from("deadlines")
    .select("tender_id, due_at")
    .in("tender_id", active.map((t) => t.id))
    .eq("type", "submission")
    .gte("due_at", new Date(now).toISOString())
    .order("due_at");
  if (error) throw new Error("Could not load deadlines");
  const next = new Map<string, string>();
  for (const d of data ?? []) if (!next.has(d.tender_id)) next.set(d.tender_id, israelDate(d.due_at)!);
  if (!next.size) return { kind: "none" };
  const date = [...next.values()].sort()[0];
  const ids = [...next].filter(([, day]) => day === date).map(([id]) => id);
  return ids.length === 1 ? { kind: "found", tenderId: ids[0], date } : { kind: "tie", tenderIds: ids, date };
}

// YYYY-MM-DD in Israel time, as the n8n sub-workflows compare dates
const isoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jerusalem",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
export const israelDate = (iso: string | null) => (iso ? isoDate.format(new Date(iso)) : null);
const isoTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const israelTime = (iso: string | null) => (iso ? isoTime.format(new Date(iso)) : null);

// The state of a task, with "overdue" computed by the app's own rule (isOverdue in lib/analysis:
// the exact due time has passed and the task is not done), so n8n, the screens, the dashboard and
// the summary always agree. n8n reads is_overdue and does not compare dates itself (ADR-40).
// countOverdue=false: the task is in a tender that is not counted, see overdueCounts below.
export function taskState(x: { due_at: string | null; is_done: boolean }, now: number, countOverdue = true) {
  return {
    status: x.is_done ? "הושלמה" : "פתוחה",
    due_date: israelDate(x.due_at),
    due_time: israelTime(x.due_at),
    is_overdue: countOverdue && isOverdue(x, now),
  };
}

// Which tenders' overdue tasks count, as on the matching screen: across all tenders only the
// active ones (like the dashboard and the "מכרזים פעילים" badges); a single tender always
// (like the tender page, where overdue tasks are red in every status).
export const overdueCounts = (scope: string, status: TenderStatus) => scope !== "all" || ACTIVE_STATUSES.includes(status);

type Resolution = { kind: "found"; tender: TenderRow } | { kind: "none" } | { kind: "ambiguous"; tenders: TenderRow[] };

// Finds a tender by its alias, its full name, or a unique part of its real name. The search runs
// here, on the real names, so the model only ever sees aliases.
export function resolveTender(dir: Directory, map: PrivacyMap, query: unknown): Resolution {
  const text = String(query ?? "");
  const byAlias = map.tenderIdForAlias(text);
  if (byAlias) {
    const tender = dir.tenders.find((t) => t.id === byAlias);
    if (tender) return { kind: "found", tender };
  }
  const q = normalizeName(text);
  if (q.length < 2) return { kind: "none" };
  const exact = dir.tenders.filter((t) => normalizeName(t.name) === q);
  if (exact.length === 1) return { kind: "found", tender: exact[0] };
  const partial = exact.length ? exact : dir.tenders.filter((t) => normalizeName(t.name).includes(q));
  if (partial.length === 1) return { kind: "found", tender: partial[0] };
  return partial.length ? { kind: "ambiguous", tenders: partial } : { kind: "none" };
}

type TaskRow = {
  id: string;
  tender_id: string;
  title: string;
  due_at: string | null;
  is_done: boolean;
  source_refs: SourceRef[] | null;
  task_assignees: { team_member_id: string }[];
};

const TASK_COLUMNS = "id, tender_id, title, due_at, is_done, source_refs, task_assignees(team_member_id)";

function assignedTo(map: PrivacyMap, task: TaskRow): string | null {
  const names = task.task_assignees.map((a) => map.memberName(a.team_member_id)).filter(Boolean);
  return names.length ? names.join(", ") : null;
}

const sourcesOf = (key: string, kind: SourceKind, itemId: string, refs: SourceRef[] | null) =>
  (refs ?? []).slice(0, 10).map((_, ref) => sourceId(key, { kind, itemId, ref }));

// ---- Tool: Get Operational Data ----
// The same shape as the data list in the existing "Filter Operational Data" code node. Its tested
// logic (is_done, is_overdue, open and completed tasks) keeps running in n8n on this data.
export async function getOperationalData(
  db: SupabaseClient,
  dir: Directory,
  map: PrivacyMap,
  input: { tender_name?: unknown; scope?: unknown },
  now = Date.now(),
) {
  const scope = String(input.scope ?? "").trim().toLowerCase();
  let selected: TenderRow[] = activeOnly(dir.tenders);
  let resolved: string | null = null;
  let candidates: string[] = [];
  if (scope === "single") {
    const r = resolveTender(dir, map, input.tender_name);
    selected = r.kind === "found" ? [r.tender] : [];
    if (r.kind === "found") resolved = map.tenderName(r.tender.id);
    if (r.kind === "ambiguous") candidates = r.tenders.map((t) => map.tenderName(t.id)!);
  }

  const tasks: TaskRow[] = [];
  if (selected.length) {
    const { data, error } = await db
      .from("tasks")
      .select(TASK_COLUMNS)
      .in("tender_id", selected.map((t) => t.id))
      .order("due_at", { nullsFirst: false })
      .order("sort_order");
    if (error) throw new Error("Could not load tasks");
    tasks.push(...((data ?? []) as TaskRow[]));
  }
  const submission = await submissionDates(db, selected.map((t) => t.id), now);

  return {
    source: DATA_SOURCE,
    as_of: new Date(now).toISOString(),
    resolved_tender_name: resolved,
    ...(candidates.length ? { candidates } : {}),
    ...(scope === "single" ? {} : { tenders_included: "מכרזים פעילים בלבד" }),
    tenders: selected.map((t) => ({
      tender_name: map.tenderName(t.id),
      tender_number: map.tenderNumber(t.id),
      status: statusLabel(t.status),
      department: departmentLabel(t.department),
      submission_deadline: submission.get(t.id) ?? null,
      submission_deadline_passed: passed(submission.get(t.id) ?? null, now),
      tasks: tasks
        .filter((x) => x.tender_id === t.id)
        .map((x) => ({
          task: map.scrub(x.title),
          assigned_to: assignedTo(map, x),
          ...taskState(x, now, overdueCounts(scope, t.status)),
        })),
    })),
  };
}

// The submission deadline that matters now: the nearest one that has not passed, else the last
// one. The earliest is misleading when the deadline was extended (ADR-49).
function currentDate(isoTimes: string[], now: number): string | null {
  const sorted = [...isoTimes].sort();
  const next = sorted.find((iso) => new Date(iso).getTime() >= now) ?? sorted.at(-1);
  return next ? israelDate(next) : null;
}

// The current submission deadline of each tender
async function submissionDates(db: SupabaseClient, tenderIds: string[], now = Date.now()) {
  const result = new Map<string, string>();
  if (!tenderIds.length) return result;
  const { data, error } = await db
    .from("deadlines")
    .select("tender_id, due_at")
    .in("tender_id", tenderIds)
    .eq("type", "submission")
    .order("due_at");
  if (error) throw new Error("Could not load deadlines");
  const byTender = new Map<string, string[]>();
  for (const d of data ?? []) byTender.set(d.tender_id, [...(byTender.get(d.tender_id) ?? []), d.due_at]);
  for (const [id, times] of byTender) result.set(id, currentDate(times, now)!);
  return result;
}

// ---- Tool: Get Tender Analysis ----
// The stored analysis of one tender, with a source id for each source reference. The model
// returns those ids; the app turns them back into file, page and section from the database.
export async function getTenderAnalysis(
  db: SupabaseClient,
  dir: Directory,
  map: PrivacyMap,
  srcKey: string,
  input: { tender_name?: unknown },
  now = Date.now(),
) {
  const r = resolveTender(dir, map, input.tender_name);
  if (r.kind === "none") return { found: false, message: NOT_FOUND_MESSAGE, source: DATA_SOURCE };
  if (r.kind === "ambiguous") {
    return {
      found: false,
      message: AMBIGUOUS_MESSAGE,
      candidates: r.tenders.map((t) => map.tenderName(t.id)),
      source: DATA_SOURCE,
    };
  }
  const t = r.tender;
  const [requirements, deadlines, issues, tasks] = await Promise.all([
    db.from("requirements").select("id, text, source_refs").eq("tender_id", t.id).order("sort_order"),
    db.from("deadlines").select("id, type, title, due_at, has_time, source_refs").eq("tender_id", t.id).order("due_at"),
    db
      .from("issues")
      .select("id, category, title, explanation, suggested_question, source_refs")
      .eq("tender_id", t.id)
      .order("sort_order"),
    db.from("tasks").select(TASK_COLUMNS).eq("tender_id", t.id).order("due_at", { nullsFirst: false }).order("sort_order"),
  ]);
  if (requirements.error || deadlines.error || issues.error || tasks.error) throw new Error("Could not load the analysis");

  type DeadlineRow = { id: string; type: DeadlineType; title: string; due_at: string; has_time: boolean; source_refs: SourceRef[] | null };
  type IssueRow = {
    id: string;
    category: IssueCategory;
    title: string;
    explanation: string;
    suggested_question: string | null;
    source_refs: SourceRef[] | null;
  };
  const deadlineRows = (deadlines.data ?? []) as DeadlineRow[];
  const firstOf = (type: DeadlineType) => currentDate(deadlineRows.filter((d) => d.type === type).map((d) => d.due_at), now);
  const hasAnalysis = (requirements.data ?? []).length + (issues.data ?? []).length + deadlineRows.length > 0;

  return {
    found: true,
    has_analysis: hasAnalysis,
    ...(hasAnalysis ? {} : { message: NO_ANALYSIS_MESSAGE }),
    tender_name: map.tenderName(t.id),
    tender_number: map.tenderNumber(t.id),
    status: statusLabel(t.status),
    department: departmentLabel(t.department),
    submission_deadline: firstOf("submission"),
    submission_deadline_passed: passed(firstOf("submission"), now),
    clarification_deadline: firstOf("clarification_questions"),
    source: DATA_SOURCE,
    requirements: (requirements.data ?? []).map((x: { id: string; text: string; source_refs: SourceRef[] | null }) => ({
      requirement: map.scrub(x.text),
      source_ids: sourcesOf(srcKey, "requirement", x.id, x.source_refs),
    })),
    deadlines: deadlineRows.map((x) => ({
      type: DEADLINE_TYPE_LABELS[x.type] ?? x.type,
      title: map.scrub(x.title),
      date: israelDate(x.due_at),
      passed: passed(israelDate(x.due_at), now),
      time: x.has_time
        ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hour12: false }).format(
            new Date(x.due_at),
          )
        : null,
      source_ids: sourcesOf(srcKey, "deadline", x.id, x.source_refs),
    })),
    issues: ((issues.data ?? []) as IssueRow[]).map((x) => ({
      category: ISSUE_CATEGORY_LABELS[x.category] ?? x.category,
      title: map.scrub(x.title),
      explanation: map.scrub(x.explanation),
      suggested_question: x.suggested_question ? map.scrub(x.suggested_question) : null,
      source_ids: sourcesOf(srcKey, "issue", x.id, x.source_refs),
    })),
    tasks: ((tasks.data ?? []) as TaskRow[]).map((x) => ({
      task: map.scrub(x.title),
      assigned_to: assignedTo(map, x),
      ...taskState(x, now),
      source_ids: sourcesOf(srcKey, "task", x.id, x.source_refs),
    })),
  };
}
