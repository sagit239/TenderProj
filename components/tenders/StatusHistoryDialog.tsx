"use client";

import { useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { getStatusHistory, type StatusHistoryEntry } from "@/app/(app)/tenders/[id]/actions";

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Jerusalem",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const LOAD_FAILED = "לא הצלחנו לטעון את היסטוריית הסטטוסים. אפשר לנסות שוב.";

type State = { kind: "loading" } | { kind: "error" } | { kind: "ready"; history: StatusHistoryEntry[] };
// The answer of one request; an answer for an older request counts as still loading
type Loaded = { key: string; state: State };

// View-only panel (ADR-46): the status changes saved by automation 1, newest first.
// Loaded again on every opening, so it always shows the latest changes.
export function StatusHistoryDialog({
  open,
  onClose,
  tenderId,
  opening,
}: {
  open: boolean;
  onClose: () => void;
  tenderId: string;
  // Goes up by one on every opening, so every opening loads again
  opening: number;
}) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const key = `${tenderId}:${opening}:${attempt}`;
  const state: State = loaded?.key === key ? loaded.state : { kind: "loading" };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getStatusHistory(tenderId)
      .catch(() => null)
      .then((result) => {
        if (cancelled) return;
        setLoaded({ key, state: result?.ok ? { kind: "ready", history: result.history } : { kind: "error" } });
      });
    return () => {
      cancelled = true;
    };
  }, [open, tenderId, key]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="היסטוריית סטטוסים"
      footer={
        <>
          {state.kind === "error" && (
            <Button variant="primary" onClick={() => setAttempt((n) => n + 1)}>
              ניסיון חוזר
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            סגירה
          </Button>
        </>
      }
    >
      {state.kind === "loading" && (
        <p role="status" className="py-4 text-body text-muted">
          טוענת את היסטוריית הסטטוסים…
        </p>
      )}
      {state.kind === "error" && (
        <p role="alert" className="rounded-control bg-accent-tint px-3 py-2 text-accent">
          {LOAD_FAILED}
        </p>
      )}
      {state.kind === "ready" && state.history.length === 0 && (
        <p className="py-4 text-body text-muted">עדיין לא נרשמו שינויי סטטוס במכרז הזה.</p>
      )}
      {state.kind === "ready" && state.history.length > 0 && (
        <ol className="divide-y divide-line" aria-label="שינויי סטטוס, מהאחרון לראשון">
          {state.history.map((row, i) => (
            <li key={`${row.changed_at}-${i}`} className="py-3">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body">
                <span>{row.old_status || "—"}</span>
                <ArrowLeft size={16} strokeWidth={1.75} className="shrink-0 text-muted" aria-label="אל" />
                <span className="font-semibold">{row.new_status || "—"}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-small text-muted">
                <time dateTime={row.changed_at}>
                  <bdi>{dateTime.format(new Date(row.changed_at)).replace(",", "")}</bdi>
                </time>
                {row.changed_by && (
                  <span>
                    על ידי <bdi className="break-all">{row.changed_by}</bdi>
                  </span>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
