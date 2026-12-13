"use server";

import { after } from "next/server";
import { createClient } from "@/lib/db/server";
import { requestStatusHistory, sendStatusChangeEvent } from "@/lib/n8n";
import { loadTenderSummary, summaryPartsText } from "@/lib/summary";
import { cleanTenderNumber, STATUSES } from "@/lib/tenders";
import type { SummaryPart, TenderStatus } from "@/lib/types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StatusChangeResult =
  | { ok: true; changed: boolean }
  | { ok: false; error: "unauthorized" | "invalid" | "not_found" | "failed" }
  // The status changed meanwhile (or the row could not be changed); current = what is saved now
  | { ok: false; error: "conflict"; current: TenderStatus | null };

// Saves a new tender status (RLS: only the signed-in user can read or change tenders).
// After a real, successful change, the n8n status history event is sent in the background.
export async function changeTenderStatus(tenderId: string, next: string): Promise<StatusChangeResult> {
  if (typeof tenderId !== "string" || !UUID.test(tenderId)) return { ok: false, error: "invalid" };
  if (!STATUSES.some((s) => s.key === next)) return { ok: false, error: "invalid" };
  const newStatus = next as TenderStatus;

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) return { ok: false, error: "unauthorized" };
  const email = typeof auth.claims.email === "string" ? auth.claims.email : "";

  const { data: current, error: readError } = await supabase
    .from("tenders")
    .select("id, name, tender_number, status")
    .eq("id", tenderId)
    .maybeSingle();
  if (readError) return { ok: false, error: "failed" };
  if (!current) return { ok: false, error: "not_found" };
  if (current.status === newStatus) return { ok: true, changed: false };

  // Only if the status is still the one just read; the returned row proves the save happened
  const { data: saved, error: saveError } = await supabase
    .from("tenders")
    .update({ status: newStatus })
    .eq("id", tenderId)
    .eq("status", current.status)
    .select("id, name, tender_number, status")
    .maybeSingle();
  if (saveError) return { ok: false, error: "failed" };
  if (!saved) {
    const { data: now } = await supabase.from("tenders").select("status").eq("id", tenderId).maybeSingle();
    return { ok: false, error: "conflict", current: (now?.status as TenderStatus | undefined) ?? null };
  }

  const changedAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  if (email) {
    // after() keeps running once the response is sent (on Vercel through waitUntil)
    after(() =>
      sendStatusChangeEvent({
        tender_id: saved.id,
        tender_name: saved.name,
        tender_number: saved.tender_number ?? null,
        old_status: current.status,
        new_status: saved.status,
        changed_by: email,
        changed_at: changedAt,
      }),
    );
  } else {
    console.error(`[n8n] status history: no email for the signed-in user, event not sent (tender ${tenderId})`);
  }
  return { ok: true, changed: true };
}

// Saves the tender number, or clears it (ADR-44). RLS: only signed-in users can change tenders.
export async function updateTenderNumber(
  tenderId: string,
  value: string,
): Promise<{ ok: true; tender_number: string | null } | { ok: false; error: "unauthorized" | "invalid" | "not_found" | "failed" }> {
  if (typeof tenderId !== "string" || !UUID.test(tenderId)) return { ok: false, error: "invalid" };
  const tenderNumber = cleanTenderNumber(value);
  if (tenderNumber === undefined) return { ok: false, error: "invalid" };

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) return { ok: false, error: "unauthorized" };
  const { data, error } = await supabase
    .from("tenders")
    .update({ tender_number: tenderNumber })
    .eq("id", tenderId)
    .select("tender_number")
    .maybeSingle();
  if (error) return { ok: false, error: "failed" };
  if (!data) return { ok: false, error: "not_found" };
  return { ok: true, tender_number: data.tender_number };
}

export type EmailDraft = {
  parts: Record<SummaryPart, string>;
  members: { id: string; name: string; email: string }[];
};

// Text of the four parts and the team list, for the "שליחה במייל" dialog; null on failure
export async function getEmailDraft(tenderId: string): Promise<EmailDraft | null> {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) return null;

  try {
    const [summary, members] = await Promise.all([
      loadTenderSummary(supabase, tenderId),
      supabase.from("team_members").select("id, name, email").order("name"),
    ]);
    if (!summary || members.error) return null;
    return { parts: summaryPartsText(summary), members: members.data };
  } catch {
    return null;
  }
}

export type StatusHistoryEntry = {
  changed_at: string;
  old_status: string;
  new_status: string;
  // The team member's name when the email belongs to one, otherwise the email as saved
  changed_by: string;
};

export type StatusHistoryResponse =
  | { ok: true; history: StatusHistoryEntry[] }
  | { ok: false; error: "unauthorized" | "invalid" | "not_found" | "not_configured" | "failed" };

// Status history of one tender (ADR-46), read from n8n on every call. The tender must be readable
// by the signed-in user (RLS) before anything is requested; only the tender id goes to n8n.
export async function getStatusHistory(tenderId: string): Promise<StatusHistoryResponse> {
  if (typeof tenderId !== "string" || !UUID.test(tenderId)) return { ok: false, error: "invalid" };
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) return { ok: false, error: "unauthorized" };
  const { data: tender, error: readError } = await supabase.from("tenders").select("id").eq("id", tenderId).maybeSingle();
  if (readError) return { ok: false, error: "failed" };
  if (!tender) return { ok: false, error: "not_found" };

  const result = await requestStatusHistory(tender.id);
  if (!result.ok) return { ok: false, error: result.error === "not_configured" ? "not_configured" : "failed" };

  // Names of team members by email; a failure here only means emails are shown
  const { data: members } = await supabase.from("team_members").select("name, email");
  const names = new Map<string, string>();
  for (const m of members ?? []) {
    const email = typeof m.email === "string" ? m.email.trim().toLowerCase() : "";
    if (email && typeof m.name === "string" && m.name.trim() && !names.has(email)) names.set(email, m.name.trim());
  }
  return {
    ok: true,
    history: result.history.map((row) => ({
      ...row,
      changed_by: names.get(row.changed_by.toLowerCase()) ?? row.changed_by,
    })),
  };
}
