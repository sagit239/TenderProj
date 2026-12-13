import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatSourceRef } from "@/lib/analysis";
import { listForStatus, tenderHref } from "@/lib/tenders";
import type { SourceRef, TenderStatus } from "@/lib/types";
import { readSourceId, type SourceKind, type SourcePointer } from "@/lib/assistant/tokens";

// Turns the source ids of an answer back into real references (ADR-39). Only ids that this app
// signed for the same conversation are accepted. File, page and section are read from the
// database with the user's own client, so the model can never invent them. Anything else is dropped.

export type AnswerSource = { label: string; href: string };

const MAX_SOURCES = 10;
const PLACES: Record<SourceKind, { table: string; tab: string }> = {
  requirement: { table: "requirements", tab: "summary" },
  deadline: { table: "deadlines", tab: "timeline" },
  task: { table: "tasks", tab: "tasks" },
  issue: { table: "issues", tab: "issues" },
};

export async function resolveSources(
  db: SupabaseClient,
  srcKey: string,
  ids: string[],
  // Only sources of these tenders: the answer and its sources are about the same tender (ADR-49)
  onlyTenders: Set<string> | null = null,
): Promise<{ sources: AnswerSource[]; dropped: number; otherTender: number }> {
  let otherTender = 0;
  const pointers: SourcePointer[] = [];
  let dropped = 0;
  for (const id of ids) {
    const p = readSourceId(srcKey, id);
    if (p) pointers.push(p);
    else dropped++;
  }
  if (!pointers.length) return { sources: [], dropped, otherTender };

  type Row = { id: string; tender_id: string; source_refs: SourceRef[] | null };
  const rows = new Map<string, Row>();
  await Promise.all(
    (Object.keys(PLACES) as SourceKind[]).map(async (kind) => {
      const itemIds = [...new Set(pointers.filter((p) => p.kind === kind).map((p) => p.itemId))];
      if (!itemIds.length) return;
      const { data, error } = await db.from(PLACES[kind].table).select("id, tender_id, source_refs").in("id", itemIds);
      if (error) throw new Error("Could not load sources");
      for (const row of (data ?? []) as Row[]) rows.set(`${kind}:${row.id}`, row);
    }),
  );

  const tenderIds = [...new Set([...rows.values()].map((r) => r.tender_id))];
  const statuses = new Map<string, TenderStatus>();
  if (tenderIds.length) {
    const { data, error } = await db.from("tenders").select("id, status").in("id", tenderIds);
    if (error) throw new Error("Could not load sources");
    for (const t of data ?? []) statuses.set(t.id, t.status as TenderStatus);
  }

  const seen = new Set<string>();
  const sources: AnswerSource[] = [];
  for (const p of pointers) {
    const row = rows.get(`${p.kind}:${p.itemId}`);
    const ref = row?.source_refs?.[p.ref];
    const status = row ? statuses.get(row.tender_id) : undefined;
    if (!row || !ref || !status) {
      dropped++;
      continue;
    }
    if (onlyTenders && !onlyTenders.has(row.tender_id)) {
      otherTender++;
      continue;
    }
    const label = formatSourceRef(ref);
    const key = `${row.tender_id}:${label}`;
    if (seen.has(key) || sources.length >= MAX_SOURCES) continue;
    seen.add(key);
    sources.push({
      label,
      href: `${tenderHref(row.tender_id, listForStatus(status), PLACES[p.kind].tab)}#item-${row.id}`,
    });
  }
  return { sources, dropped, otherTender };
}
