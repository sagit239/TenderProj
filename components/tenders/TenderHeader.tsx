"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, CloudUpload, FileText, History, Mail, MoreHorizontal, Pencil, Printer, Trash2 } from "lucide-react";
import { Breadcrumb } from "@/components/ui/Breadcrumb";
import { Button, buttonClasses } from "@/components/ui/Button";
import { ConfirmDeleteDialog } from "@/components/ui/ConfirmDeleteDialog";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Select } from "@/components/ui/Field";
import { MenuButton } from "@/components/ui/MenuButton";
import { useToast } from "@/components/ui/Toast";
import { changeTenderStatus, updateTenderNumber } from "@/app/(app)/tenders/[id]/actions";
import {
  LIST_LABELS,
  STATUSES,
  TENDER_NUMBER_MAX,
  listForStatus,
  listHref,
  tenderNumberError,
  type TenderList,
} from "@/lib/tenders";
import { deleteTender } from "@/lib/tenders-storage";
import type { Tender, TenderStatus } from "@/lib/types";
import { EmailDialog } from "./EmailDialog";
import { StatusHistoryDialog } from "./StatusHistoryDialog";
import { DepartmentTag } from "./Tags";

const MOVED_MESSAGES: Record<TenderList, string> = {
  active: "המכרז הועבר למכרזים פעילים",
  archive: "המכרז הועבר לארכיון",
  submitted: "המכרז הועבר להוגשו",
};

// What the status change does, shown before it is confirmed
function statusChangeText(from: TenderStatus, to: TenderStatus) {
  const list = listForStatus(to);
  if (list === listForStatus(from)) return `המכרז יישאר ב${LIST_LABELS[list]}.`;
  const moved = `המכרז יעבור ל${LIST_LABELS[list]}.`;
  return list === "active" ? moved : `${moved} תזכורות למכרז הזה לא יישלחו.`;
}

const iconButton =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-control border border-text bg-white text-text hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text md:size-[38px]";

const DRIVE_ERRORS: Record<string, string> = {
  timeout:
    "הייצוא ל-Google Drive לקח יותר מדי זמן. ייתכן שהמסמך נוצר בכל זאת, לכן כדאי לבדוק בתיקייה ב-Drive לפני שמנסים שוב.",
  not_found: "המכרז לא נמצא.",
  unauthorized: "צריך להתחבר מחדש כדי לייצא.",
};
const DRIVE_FAILED = "הייצוא ל-Google Drive לא הצליח. אפשר לנסות שוב.";

export function TenderHeader({
  tender,
  from,
  driveExport,
  statusHistory,
}: {
  tender: Tender;
  from: TenderList;
  // Shown only when the n8n export is set up on the server (ADR-38)
  driveExport: boolean;
  // The "status history" button, shown only when its n8n read path is set up (ADR-46)
  statusHistory: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [status, setStatus] = useState<TenderStatus>(tender.status);
  const [saving, setSaving] = useState(false);
  // The status waiting for confirmation
  const [pending, setPending] = useState<TenderStatus | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyOpening, setHistoryOpening] = useState(0);
  // Tender number (ADR-44): the saved value, and the dialog's draft while it is open (null: closed)
  const [tenderNumber, setTenderNumber] = useState(tender.tender_number);
  const [numberDraft, setNumberDraft] = useState<string | null>(null);
  const [numberError, setNumberError] = useState<string | undefined>();
  const [numberSaving, setNumberSaving] = useState(false);
  const numberInput = useRef<HTMLInputElement>(null);
  const numberOpen = numberDraft !== null;
  // The native dialog focuses its first button when it opens; the field is what the user came for
  useEffect(() => {
    if (!numberOpen) return;
    const frame = requestAnimationFrame(() => numberInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [numberOpen]);

  async function saveNumber() {
    if (numberDraft === null || numberSaving) return;
    const problem = tenderNumberError(numberDraft);
    setNumberError(problem);
    if (problem) return;
    setNumberSaving(true);
    const result = await updateTenderNumber(tender.id, numberDraft).catch(() => null);
    setNumberSaving(false);
    if (!result?.ok) {
      setNumberError("מספר המכרז לא נשמר. אפשר לנסות שוב.");
      return;
    }
    setTenderNumber(result.tender_number);
    setNumberDraft(null);
    toast(result.tender_number ? "מספר המכרז נשמר" : "מספר המכרז נמחק");
    router.refresh();
  }
  const [exporting, setExporting] = useState(false);
  // Blocks a second export before the first one answers (each export creates a new document)
  const exportingRef = useRef(false);

  async function changeStatus(next: TenderStatus) {
    const previous = status;
    setPending(null);
    setStatus(next);
    setSaving(true);
    const result = await changeTenderStatus(tender.id, next).catch(() => null);
    setSaving(false);
    if (!result?.ok) {
      if (result?.error === "conflict") {
        // Show the status that is saved now
        setStatus(result.current ?? previous);
        toast("הסטטוס של המכרז השתנה בינתיים. אפשר לבחור שוב.", "error");
        router.refresh();
      } else {
        setStatus(previous);
        toast("שינוי הסטטוס לא נשמר. אפשר לנסות שוב.", "error");
      }
      return;
    }
    const list = listForStatus(next);
    toast(list !== listForStatus(previous) ? MOVED_MESSAGES[list] : "נשמר");
    router.refresh();
  }

  // Fetches the file first, so a failure shows a message instead of an error page
  async function downloadWord() {
    try {
      const res = await fetch(`/api/tenders/${tender.id}/export/docx`);
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `${tender.name.replace(/[\/:*?"<>|]+/g, "-").trim() || "מכרז"}.docx`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      toast("הקובץ לא נוצר. אפשר לנסות שוב.", "error");
    }
  }

  // Sends the summary to n8n, which creates a Google Docs document in the tender's Drive folder.
  // Not retried automatically: a retry could create a second document.
  async function exportToDrive() {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const res = await fetch(`/api/tenders/${tender.id}/export/drive`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.document_url || !data?.folder_url) {
        toast(DRIVE_ERRORS[data?.error] ?? DRIVE_FAILED, "error");
        return;
      }
      toast("הסיכום נשמר ב-Google Drive", "info", [
        { label: "פתיחת המסמך", href: data.document_url, external: true },
        { label: "פתיחת התיקייה", href: data.folder_url, external: true },
      ]);
    } catch {
      toast(DRIVE_FAILED, "error");
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }

  return (
    <div className="mb-4">
      <Breadcrumb href={listHref(from, tender)} label={LIST_LABELS[from]} current={tender.name} />
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="min-w-0 text-h1 break-words">{tender.name}</h1>
            <DepartmentTag department={tender.department} />
          </div>
          {/* The number under the name, with its edit button; without a number, a button to add one */}
          <div className="mt-1 flex items-center gap-1 text-body text-muted">
            {tenderNumber ? (
              <>
                <span>
                  מספר מכרז: <bdi className="text-charcoal">{tenderNumber}</bdi>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setNumberError(undefined);
                    setNumberDraft(tenderNumber);
                  }}
                  aria-label="עריכת מספר המכרז"
                  title="עריכת מספר המכרז"
                  className="inline-flex size-11 items-center justify-center rounded-control hover:bg-surface hover:text-text focus-visible:outline-2 focus-visible:outline-text md:size-8"
                >
                  <Pencil size={14} strokeWidth={1.75} aria-hidden />
                </button>
              </>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setNumberError(undefined);
                  setNumberDraft("");
                }}
              >
                הוספת מספר מכרז
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          {/* The status and, next to it, its history (ADR-46) */}
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1 md:w-[180px] md:flex-none">
              <label htmlFor="tender-status" className="sr-only">
                סטטוס
              </label>
              <Select
                id="tender-status"
                value={status}
                disabled={saving}
                onChange={(e) => setPending(e.target.value as TenderStatus)}
              >
                {STATUSES.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </Select>
            </div>
            {statusHistory && (
              <button
                type="button"
                onClick={() => {
                  setHistoryOpening((n) => n + 1);
                  setHistoryOpen(true);
                }}
                className={`${buttonClasses("secondary")} shrink-0`}
              >
                <History size={16} strokeWidth={1.75} aria-hidden />
                היסטוריית סטטוסים
              </button>
            )}
          </div>
          {/* On mobile: export and email on their own row (DESIGN: התאמה לנייד) */}
          <div className="flex items-center gap-2">
            <MenuButton
              className="flex-1 md:flex-none"
              buttonClassName={`${buttonClasses("secondary")} w-full`}
              disabled={exporting}
              // On phones the export button sits at the right edge of the screen, so its menu opens
              // toward the inside (lined up with the button's right edge); on desktop it is unchanged
              menuPositionClassName="start-0 md:start-auto md:end-0"
              items={[
                { label: "Word", icon: <FileText size={16} strokeWidth={1.75} aria-hidden />, onSelect: downloadWord },
                {
                  label: "PDF (הדפסה)",
                  icon: <Printer size={16} strokeWidth={1.75} aria-hidden />,
                  onSelect: () => window.open(`/print/tenders/${tender.id}?auto=1`, "_blank"),
                },
                ...(driveExport
                  ? [
                      {
                        label: "Google Drive",
                        icon: <CloudUpload size={16} strokeWidth={1.75} aria-hidden />,
                        onSelect: exportToDrive,
                      },
                    ]
                  : []),
              ]}
            >
              {exporting ? "מייצא ל-Drive…" : "ייצוא"}
              {!exporting && <ChevronDown size={16} strokeWidth={1.75} aria-hidden />}
            </MenuButton>
            <button
              type="button"
              onClick={() => setEmailOpen(true)}
              className={`${buttonClasses("secondary")} flex-1 md:flex-none`}
            >
              <Mail size={16} strokeWidth={1.75} aria-hidden />
              שליחה במייל
            </button>
            <MenuButton
              label="פעולות נוספות"
              buttonClassName={iconButton}
              items={[
                {
                  label: "מחיקת מכרז",
                  icon: <Trash2 size={16} strokeWidth={1.75} aria-hidden />,
                  danger: true,
                  onSelect: () => setDeleteOpen(true),
                },
              ]}
            >
              <MoreHorizontal size={18} strokeWidth={1.75} />
            </MenuButton>
          </div>
        </div>
      </div>

      <Dialog
        open={pending !== null}
        onClose={() => setPending(null)}
        title={`לשנות את הסטטוס ל"${STATUSES.find((s) => s.key === pending)?.label}"?`}
        footer={
          <>
            <Button variant="primary" onClick={() => pending && changeStatus(pending)}>
              שינוי סטטוס
            </Button>
            <Button variant="secondary" onClick={() => setPending(null)}>
              ביטול
            </Button>
          </>
        }
      >
        {pending && <p className="text-body text-muted">{statusChangeText(status, pending)}</p>}
      </Dialog>
      <Dialog
        open={numberDraft !== null}
        onClose={() => !numberSaving && setNumberDraft(null)}
        title={tenderNumber ? "עריכת מספר המכרז" : "הוספת מספר מכרז"}
        footer={
          <>
            <Button variant="primary" onClick={saveNumber} disabled={numberSaving}>
              {numberSaving ? "שומרת…" : "שמירה"}
            </Button>
            <Button variant="secondary" onClick={() => setNumberDraft(null)} disabled={numberSaving}>
              ביטול
            </Button>
          </>
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveNumber();
          }}
          noValidate
        >
          <Field
            id="edit-tender-number"
            label="מספר מכרז (לא חובה)"
            error={numberError}
            hint="כפי שהוא מופיע במסמכי המכרז. שדה ריק מוחק את המספר."
          >
            <Input
              id="edit-tender-number"
              ref={numberInput}
              value={numberDraft ?? ""}
              dir="auto"
              maxLength={TENDER_NUMBER_MAX + 10}
              placeholder="לדוגמה: 0012/2026"
              error={numberError}
              disabled={numberSaving}
              onChange={(e) => {
                setNumberDraft(e.target.value);
                if (numberError) setNumberError(tenderNumberError(e.target.value));
              }}
            />
          </Field>
        </form>
      </Dialog>
      {statusHistory && (
        <StatusHistoryDialog
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          tenderId={tender.id}
          opening={historyOpening}
        />
      )}
      <EmailDialog open={emailOpen} onClose={() => setEmailOpen(false)} tender={tender} />
      <ConfirmDeleteDialog
        open={deleteOpen}
        title={`למחוק את "${tender.name}"?`}
        description="יימחקו גם כל הניתוח, המשימות, התזכורות והקבצים. אי אפשר לבטל את הפעולה."
        onClose={() => setDeleteOpen(false)}
        onConfirm={async () => {
          const ok = await deleteTender(tender.id);
          if (ok) {
            toast("המכרז נמחק");
            router.push(listHref(from, tender));
            router.refresh();
          }
          return ok;
        }}
      />
    </div>
  );
}
