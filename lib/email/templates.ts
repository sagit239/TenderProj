import "server-only";
import type { Email } from "@/lib/email";
import { ISSUE_CATEGORY_LABELS } from "@/lib/analysis";
import { EMPTY_PART_TEXT, SUMMARY_PARTS } from "@/lib/summary";

// Hebrew, right-to-left emails with a plain-text version (ARCHITECTURE: lib/email)

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function layout(body: string) {
  return `<!doctype html>
<html lang="he" dir="rtl">
<body style="margin:0;padding:24px;background:#F5F5F6;font-family:Heebo,Arial,sans-serif;color:#1E1E21;direction:rtl;text-align:right">
  <div style="max-width:560px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E2E5;border-radius:12px;padding:24px">
    ${body}
  </div>
</body>
</html>`;
}

const row = (label: string, value: string) =>
  `<tr><td style="padding:4px 0 4px 16px;color:#6E6E73;white-space:nowrap;vertical-align:top">${label}</td><td style="padding:4px 0;font-weight:600">${escapeHtml(value)}</td></tr>`;

// The details may hold several lines, links and email addresses; shown as plain text
const detailsRow = (details: string) =>
  `<tr><td style="padding:4px 0 4px 16px;color:#6E6E73;white-space:nowrap;vertical-align:top">פירוט</td><td style="padding:4px 0">${escapeHtml(details).replace(/\r?\n/g, "<br>")}</td></tr>`;

export type ReminderContent = {
  recipientName: string | null;
  tenderName: string;
  taskTitle: string;
  due: string | null;
  // The task details line (ADR-33), or null
  details: string | null;
};

// One reminder = one task only (PRD F7)
export function reminderEmail(to: string, c: ReminderContent): Email {
  const greeting = c.recipientName ? `שלום ${c.recipientName},` : "שלום,";
  const html = layout(`
    <p style="margin:0 0 16px">${escapeHtml(greeting)}</p>
    <p style="margin:0 0 16px">תזכורת למשימה במכרז:</p>
    <table style="border-collapse:collapse;margin:0 0 16px">
      ${row("מכרז", c.tenderName)}
      ${row("משימה", c.taskTitle)}
      ${c.due ? row("מועד", c.due) : ""}
      ${c.details ? detailsRow(c.details) : ""}
    </table>
    <p style="margin:0;color:#6E6E73;font-size:13px">לשאלות אפשר להשיב למייל הזה.</p>`);
  const text = [
    greeting,
    "",
    "תזכורת למשימה במכרז:",
    `מכרז: ${c.tenderName}`,
    `משימה: ${c.taskTitle}`,
    ...(c.due ? [`מועד: ${c.due}`] : []),
    ...(c.details ? ["פירוט:", c.details] : []),
    "",
    "לשאלות אפשר להשיב למייל הזה.",
  ].join("\n");
  return { to, subject: `תזכורת: ${c.taskTitle} · ${c.tenderName}`, html, text };
}

// ---- Tender summary email: the same look as the Word export (lib/export/docx.ts) ----
// The user's edited text is kept word for word. Lines that still have the draft's shape
// (lib/summary partLines) are laid out like the Word file: section headings, bullets,
// tables for the schedule and the tasks, and the problem clauses. Any other line is shown as is.

const DOC_FONT = "Arial,Helvetica,sans-serif";
const DOC_TEXT = "#1E1E21";
const DOC_MUTED = "#6E6E73";
const DOC_LINE = "#C9C9CD";
const DOC_RED = "#A3140F";

const SECTION_LABELS = new Map(SUMMARY_PARTS.map((p) => [`${p.label}:`, p]));
const CATEGORIES = new Set(Object.values(ISSUE_CATEGORY_LABELS));
const DEADLINE_LINE = /^•\s*(.+)\s\(([^()]+)\):\s(.*?)\s·\sאחראים:\s(.*?)\s·\s([^·]+)$/;
const TASK_LINE = /^•\s*(.+?)\s·\sמועד:\s(.*?)\s·\sאחראים:\s(.*?)\s·\s([^·]+)$/;
const ISSUE_LINE = /^•\s*([^:]+):\s(.+)$/;

const p = (html: string, style = "") => `<p style="margin:0 0 6px;${style}">${html}</p>`;

// keep: columns that never wrap (dates and states), so a phone does not split them mid-word
function docTable(head: string[], rows: string[][], keep: number[]) {
  const cell = `border:1px solid ${DOC_LINE};padding:4px 7px;font-size:13px;line-height:1.45;text-align:right;vertical-align:top;overflow-wrap:break-word`;
  const style = (i: number) => (keep.includes(i) ? `${cell};white-space:nowrap` : cell);
  return `<table dir="rtl" role="table" width="100%" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:4px 0 10px;direction:rtl">
<thead><tr>${head.map((h, i) => `<th style="${style(i)};font-weight:bold">${escapeHtml(h)}</th>`).join("")}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td style="${style(i)}">${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
</table>`;
}

export function summaryEmailHtml(subject: string, body: string): string {
  const out: string[] = [];
  let section: string | null = null;
  let rows: string[][] = [];
  let bullets: string[] = [];
  let lines: string[] = [];

  const flush = () => {
    if (rows.length > 0) {
      out.push(
        section === "deadlines"
          ? docTable(["מועד", "סוג", "תאריך", "אחראים", "מצב"], rows, [2, 4])
          : docTable(["משימה", "מועד", "אחראים", "מצב"], rows, [1, 3]),
      );
      rows = [];
    }
    if (bullets.length > 0) {
      out.push(`<ul style="margin:0 0 8px;padding:0 22px 0 0">${bullets.map((b) => `<li style="margin:0 0 6px">${b}</li>`).join("")}</ul>`);
      bullets = [];
    }
    if (lines.length > 0) {
      out.push(p(lines.join("<br>")));
      lines = [];
    }
  };

  for (const raw of body.trim().split(/\r?\n/)) {
    const line = raw.trimEnd();
    const bare = line.trim();
    const heading = SECTION_LABELS.get(bare);
    if (heading) {
      flush();
      section = heading.key;
      out.push(`<h2 style="margin:19px 0 8px;font-size:19px;line-height:1.3;font-weight:bold;color:${DOC_TEXT}">${escapeHtml(heading.label)}</h2>`);
      continue;
    }
    if (bare === "") {
      flush();
      continue;
    }
    if (bare === EMPTY_PART_TEXT) {
      flush();
      out.push(p(escapeHtml(bare), `color:${DOC_MUTED}`));
      continue;
    }
    const table = section === "deadlines" ? DEADLINE_LINE.exec(bare) : section === "tasks" ? TASK_LINE.exec(bare) : null;
    if (table) {
      if (bullets.length > 0 || lines.length > 0) flush();
      rows.push(section === "deadlines" ? [table[1], table[2], table[3], table[4], table[5]] : [table[1], table[2], table[3], table[4]]);
      continue;
    }
    if (rows.length > 0) flush();
    const issue = section === "issues" ? ISSUE_LINE.exec(bare) : null;
    if (issue && CATEGORIES.has(issue[1].trim())) {
      flush();
      out.push(
        p(
          `<span style="font-weight:bold;color:${DOC_RED}">${escapeHtml(issue[1].trim())} · </span><span style="font-weight:bold">${escapeHtml(issue[2])}</span>`,
          "margin-top:10px",
        ),
      );
      continue;
    }
    if (section === "issues" && /^\s/.test(line)) {
      flush();
      if (bare.startsWith("מקור:")) out.push(p(escapeHtml(bare), `color:${DOC_MUTED};font-size:13px`));
      else if (bare.startsWith("שאלת הבהרה:")) {
        out.push(p(`<span style="font-weight:bold">שאלת הבהרה:</span>${escapeHtml(bare.slice("שאלת הבהרה:".length))}`, "margin-bottom:12px"));
      } else out.push(p(escapeHtml(bare)));
      continue;
    }
    if (/^[•\-]\s/.test(bare)) {
      if (lines.length > 0) flush();
      bullets.push(escapeHtml(bare.replace(/^[•\-]\s+/, "")));
      continue;
    }
    if (bullets.length > 0) flush();
    lines.push(escapeHtml(bare));
  }
  flush();

  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>@media (max-width:480px){.doc{padding:18px 14px !important}.doc h1{font-size:22px !important}.doc td,.doc th{font-size:12px !important;padding:4px 5px !important}}</style>
</head>
<body style="margin:0;padding:0;background:#FFFFFF;direction:rtl;text-align:right">
  <div class="doc" dir="rtl" style="max-width:680px;margin:0 auto;padding:28px 24px;font-family:${DOC_FONT};font-size:15px;line-height:1.55;color:${DOC_TEXT};direction:rtl;text-align:right">
    <h1 style="margin:0 0 14px;font-size:26px;line-height:1.25;font-weight:bold;color:${DOC_TEXT}">${escapeHtml(subject)}</h1>
    ${out.join("\n    ")}
  </div>
</body>
</html>`;
}

// The tender summary as edited in "שליחה במייל": the user's text as is, laid out like the Word export
export function summaryEmail(to: string, subject: string, body: string): Email {
  return { to, subject, html: summaryEmailHtml(subject, body), text: body.trim() };
}

export type FailedReminderLine ={ tenderName: string; taskTitle: string; recipient: string; reason: string };

// Sent to the user after a run in which reminders failed
export function failureAlertEmail(to: string, lines: FailedReminderLine[]): Email {
  const cell = "padding:6px 0 6px 12px;border-bottom:1px solid #E2E2E5;text-align:right";
  const rows = lines
    .map(
      (l) =>
        `<tr><td style="${cell}">${escapeHtml(l.tenderName)}</td><td style="${cell}">${escapeHtml(l.taskTitle)}</td><td style="${cell}" dir="ltr">${escapeHtml(l.recipient)}</td><td style="${cell}">${escapeHtml(l.reason)}</td></tr>`,
    )
    .join("");
  const head = (s: string) => `<th style="${cell};color:#6E6E73;font-weight:500">${s}</th>`;
  const html = layout(`
    <p style="margin:0 0 16px;color:#A3140F;font-weight:600">${lines.length === 1 ? "תזכורת אחת לא נשלחה" : `${lines.length} תזכורות לא נשלחו`}</p>
    <table style="border-collapse:collapse;width:100%;font-size:14px">
      <tr>${head("מכרז")}${head("משימה")}${head("נמען")}${head("סיבה")}</tr>
      ${rows}
    </table>
    <p style="margin:16px 0 0;color:#6E6E73;font-size:13px">אפשר לראות את הפרטים ולסמן כטופל במסך "מכרזים פעילים".</p>`);
  const text = [
    `${lines.length} תזכורות לא נשלחו:`,
    ...lines.map((l) => `- ${l.tenderName} · ${l.taskTitle} · ${l.recipient} · ${l.reason}`),
    "",
    'אפשר לראות את הפרטים ולסמן כטופל במסך "מכרזים פעילים".',
  ].join("\n");
  return { to, subject: `תזכורות לא נשלחו (${lines.length})`, html, text };
}
