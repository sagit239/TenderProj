import "server-only";
import type { createClient } from "@/lib/db/server";
import { DEADLINE_TYPE_LABELS } from "@/lib/analysis";
import type { DeadlineType } from "@/lib/types";

// Builds the JSON that automation 2 (Tender Summary Export to Google Drive) expects (ADR-38).
// Missing values are sent as null, never invented.

export type DriveExportPayload = {
  tender_id: string;
  tender_name: string;
  requirements: { requirement: string; mandatory: null }[];
  tasks: { task: string; assigned_to: string | null; due_date: string | null; is_done: boolean }[];
  clarification_questions: string[];
  timeline: { event: string; date: string }[];
};

type Supabase = Awaited<ReturnType<typeof createClient>>;

// YYYY-MM-DD in Israel time
const isoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jerusalem",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const toDate = (iso: string) => isoDate.format(new Date(iso));

// The same question written twice (spaces or letter case aside) is sent once
const questionKey = (q: string) => q.replace(/\s+/g, " ").trim().toLowerCase();

export function uniqueQuestions(questions: (string | null)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of questions) {
    const text = raw?.trim();
    if (!text) continue;
    const key = questionKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(text);
  }
  return result;
}

type TaskRow = {
  title: string;
  due_at: string | null;
  is_done: boolean;
  task_assignees: { team_member_id: string }[];
};

// Reads with the signed-in user's client, so the database access rules (RLS) apply;
// null if the tender is not found or not accessible
export async function loadDriveExportPayload(
  supabase: Supabase,
  tenderId: string,
): Promise<DriveExportPayload | null> {
  const [tender, requirements, deadlines, tasks, members, issues] = await Promise.all([
    supabase.from("tenders").select("id, name").eq("id", tenderId).maybeSingle(),
    supabase.from("requirements").select("text").eq("tender_id", tenderId).order("sort_order"),
    supabase.from("deadlines").select("type, title, due_at").eq("tender_id", tenderId).order("due_at"),
    supabase
      .from("tasks")
      .select("title, due_at, is_done, task_assignees(team_member_id)")
      .eq("tender_id", tenderId)
      .order("due_at", { nullsFirst: false })
      .order("sort_order"),
    supabase.from("team_members").select("id, name"),
    supabase.from("issues").select("suggested_question").eq("tender_id", tenderId).order("sort_order"),
  ]);
  if (tender.error || requirements.error || deadlines.error || tasks.error || members.error || issues.error) {
    throw new Error("Could not load the tender for the Drive export");
  }
  if (!tender.data) return null;

  const names = new Map((members.data as { id: string; name: string }[]).map((m) => [m.id, m.name]));

  return {
    tender_id: tender.data.id as string,
    tender_name: tender.data.name as string,
    // The tender data has no "mandatory" mark, so it is sent as null
    requirements: (requirements.data as { text: string }[]).map((r) => ({ requirement: r.text, mandatory: null })),
    // All tasks, done ones included, with is_done
    tasks: (tasks.data as TaskRow[]).map((t) => {
      const assignees = t.task_assignees
        .map((a) => names.get(a.team_member_id))
        .filter((n): n is string => Boolean(n));
      return {
        task: t.title,
        assigned_to: assignees.length > 0 ? assignees.join(", ") : null,
        due_date: t.due_at ? toDate(t.due_at) : null,
        is_done: t.is_done,
      };
    }),
    // Suggested questions of all problem clauses (AI and manual), without empties or duplicates
    clarification_questions: uniqueQuestions(
      (issues.data as { suggested_question: string | null }[]).map((i) => i.suggested_question),
    ),
    timeline: (deadlines.data as { type: DeadlineType; title: string; due_at: string }[]).map((d) => ({
      event: d.title?.trim() || DEADLINE_TYPE_LABELS[d.type],
      date: toDate(d.due_at),
    })),
  };
}
