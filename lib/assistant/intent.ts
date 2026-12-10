// Routing of an assistant question (ADR-42, the hybrid assistant). Pure functions, no database
// and no model: the question is read with fixed rules, and the tender and team member it names
// are found by their names. Operational questions (tasks, statuses, submission dates, deadlines,
// tender lists) are answered by the app itself; questions that need reading and reasoning go to
// the AI. When a name matches more than one tender, or names nothing, the user is asked, also
// before any AI call.

import { ACTIVE_STATUSES } from "@/lib/tenders";
import type { TenderStatus } from "@/lib/types";

export type TaskState = "overdue" | "open" | "done" | "all";
// A period that starts today; days = 0 is today only
export type Period = { days: number; label: string };

export type DirectIntent =
  | {
      kind: "tasks";
      tenderId: string | null;
      memberId: string | null;
      state: TaskState;
      period: Period | null;
      allStatuses: boolean;
    }
  | { kind: "status"; tenderId: string | null }
  | { kind: "submission"; tenderId: string }
  | { kind: "deadlines"; tenderId: string | null; period: Period | null; allStatuses: boolean; submissionOnly: boolean }
  | { kind: "tenders"; statuses: TenderStatus[] | null; label: string };

// What a follow-up question may take over from the previous direct answer. Sent back by the
// browser as is; every id is checked against the directory before it is used.
export type FollowUp = {
  kind: DirectIntent["kind"];
  tenderId: string | null;
  memberId: string | null;
  state: TaskState | null;
  allStatuses: boolean;
};

export type Route =
  | { kind: "direct"; intent: DirectIntent }
  | { kind: "clarify"; reply: string }
  // tenderIds: the tenders whose analysis the app sends along (one model call); null: the
  // question covers many tenders, so the model uses the tools
  | { kind: "ai"; tenderIds: string[] | null };

type Tender = { id: string; name: string; status: TenderStatus };
type Member = { id: string; name: string };
export type RouteInput = {
  question: string;
  tenders: Tender[];
  members: Member[];
  // The tender page the question was asked from, if any
  pageTenderId: string | null;
  followUp: FollowUp | null;
};

// Up to this many tenders, an AI question about all of them is sent with their data (one model
// call). Above it the model fetches what it needs with the tools.
export const MAX_PREFETCH_TENDERS = 6;

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const clean = (s: string) =>
  s
    .replace(BIDI, "")
    .replace(/[?!.,:;"'״׳()[\]{}/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

// Words that say nothing about which tender or person is meant
const STOP = new Set([
  "דמו", "-", "–", "מכרז", "מכרזים", "של", "את", "על", "עם", "אל", "או", "גם", "כל", "לכל", "בכל", "הכל",
  "מה", "מי", "מתי", "איך", "כמה", "אילו", "איזה", "איזו", "יש", "אין", "הוא", "היא", "הם", "הן", "זה", "הזה",
  "זאת", "הזאת", "לי", "שלי", "רק", "עוד", "כבר", "בבקשה", "תודה",
]);

// A word as written, and without one or two glued Hebrew prefix letters (ו, ה, ב, כ, ל, מ, ש)
function variants(word: string): string[] {
  const out = [word];
  const m = word.match(/^[ובכלמשה]{1,2}(.{2,})$/);
  if (m) out.push(m[1]);
  const one = word.match(/^[ובכלמשה](.{2,})$/);
  if (one && one[1] !== m?.[1]) out.push(one[1]);
  return out;
}

const tokensOf = (name: string) =>
  clean(name)
    .split(" ")
    .filter((t) => t.length >= 2 && !STOP.has(t));

function sameWord(a: string, b: string) {
  if (a === b) return true;
  // Plural, construct state and similar endings: "מעבדה" / "מעבדות"
  return a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)) && Math.abs(a.length - b.length) <= 2;
}

// The items whose names share the most words with the question. Several with the same score:
// ambiguous. A score of zero: nothing named.
function bestMatches<T extends { id: string; name: string }>(words: string[], items: T[]): T[] {
  const asked = words.filter((w) => !STOP.has(w)).flatMap(variants);
  let best: T[] = [];
  let bestScore = 0;
  for (const item of items) {
    const tokens = tokensOf(item.name);
    const score = tokens.filter((t) => asked.some((w) => sameWord(w, t))).length;
    if (score > bestScore) {
      best = [item];
      bestScore = score;
    } else if (score === bestScore && score > 0) {
      best.push(item);
    }
  }
  return best;
}

// Questions that need reading, judgment or a summary: these go to the AI
const AI_PATTERN = new RegExp(
  [
    "סיכו[ןנ]", "בעייתי", "הבהר", "סתיר", "סתירה", "סכם", "סיכום", "תקציר", "תמצ", "דריש", "נדרש", "תנאי\\s*ה?סף",
    "ערבו", "ביטוח", "קנס", "תשלום", "(?<!ב)אחריות", "המלצ", "כדאי", "למה", "מדוע", "הסבר", "נתח", "ניתוח",
    "מפרט", "דוגמ", "ניסיון", "מחזור", "תקן", "חוזה", "הסכם", "חשוב", "שאלות", "השווה", "השוואה", "הבדל", "אפשר להגיש",
    "מסמכ", "צריך להכין", "להכין", "לבדוק", "מה כתוב", "מה אומר",
  ].join("|"),
);

const TASK = /משימ|מטל/;
const ASSIGNED = /משויכ|באחריות|מוטל/;
const SUBMISSION = /מועד\s+ה?הגשה|תאריך\s+ה?הגשה|מתי\s+(?:ה?הגשה|מגישים|להגיש|צריך\s+להגיש|אפשר\s+להגיש)|עד\s+מתי\s+(?:אפשר\s+|צריך\s+)?להגיש|דד\s?ליין\s+ה?הגשה|(?:^|\s)ה?הגשות(?:\s|$)/;
const DEADLINES = /מועדים|לוח\s+ה?זמנים|דד\s?ליינ|תאריכים|מה\s+קורה|אירועים/;
const STATUS = /סטטוס|באיזה\s+שלב|מה\s+ה?מצב\s+(?:של\s+)?ה?מכרז|מצב\s+ה?מכרזים/;
const TENDER_LIST = /(?:אילו|איזה|כמה|רשימת|הצג|הראה|תראה|תציג)\s+(?:\S+\s+)?מכרזים|מכרזים\s+(?:ש|נמצאים|עומדים)/;
const ALL = /כל\s+ה?מכרזים|כלל\s+ה?מכרזים|בכל\s+ה|בסך\s+הכל|בכלל/;
const ALL_STATUSES = /ארכיון|כולל|גם\s+ב?מכרזים\s+ש|גם\s+ב?מכרזים\s+לא/;
const FOLLOW_UP = /^(?:ו|ומה|ומי|וכמה|ואילו|ובמכרז|ואצל|ול|ושל|ורק)|(?:^|\s)(?:מהן|מהם|שלה|שלו|שלהן|שלהם|אותן|אותם|רק|ומה|ואיזה|ואילו|ומי)(?:\s|$)/;
const THIS_TENDER = /(?:ב|של\s+|ל)?ה?מכרז\s+(?:הזה|הזאת|הנוכחי)/;
// "מכרז X" that names a tender; X is caught to tell the user it was not found
const NAMED_TENDER = /(?:^|\s)(?:ב|של\s+|ל|ש)?מכרז\s+(?!הזה|הזאת|הנוכחי|ש|אחר|כלשהו)(\S+(?:\s+\S+)?)/;
// "משויכות ל-X", "באחריות X": X is caught to tell the user no such team member exists
const NAMED_PERSON = /(?:משויכ\S*|באחריות|מוטלות\s+על)\s+(?:ל-?|ל|על\s+)?(\S+(?:\s+\S+)?)/;
// "המשימות של זבולון": a name after "של" (not a tender: "המשימות של המכרז", "של מכרז הכפפות")
const TASKS_OF_PERSON = /משימ\S*\s+(?:\S+\s+)?של\s+(?!ה?מכרז|כל|ה?צוות|אף)([^\s?!.,]+)/;
const NOT_A_NAME = new Set(["מי", "מישהו", "אף", "אחד", "אף אחד", "לי", "אליי", "אותי", "כל", "צוות", "המשימות", "משימות"]);

function readState(q: string): TaskState | null {
  if (/לא\s+(?:בוצע|הושלמ|נסגר|סגור|גמור)|טרם|פתוח|נשאר|ממתינ|לביצוע|עדיין/.test(q)) {
    if (/איחור|מאחר|פיגור/.test(q)) return "overdue";
    return "open";
  }
  if (/איחור|מאחר|פיגור|עבר\s+ה?מועד|חלף\s+ה?מועד/.test(q)) return "overdue";
  if (/הושלמ|בוצע|גמור|נסגר|סגור|הסתיימ|סיימ/.test(q)) return "done";
  return null;
}

function readPeriod(q: string): Period | null {
  if (/שבועיים/.test(q)) return { days: 14, label: "בשבועיים הקרובים" };
  if (/(?:ה|ב)?שבוע|7\s+ה?ימים/.test(q)) return { days: 7, label: "בשבוע הקרוב" };
  if (/(?:ה|ב)?חודש/.test(q)) return { days: 30, label: "בחודש הקרוב" };
  if (/מחר/.test(q)) return { days: 1, label: "עד מחר" };
  if (/(?:^|\s)ה?יום(?:\s|$)/.test(q)) return { days: 0, label: "היום" };
  return null;
}

function readStatuses(q: string): { statuses: TenderStatus[] | null; label: string } | null {
  if (/לא\s+ניגש/.test(q)) return { statuses: ["not_bidding"], label: "בסטטוס לא ניגשים" };
  if (/לא\s+זכינו|הפסדנו/.test(q)) return { statuses: ["lost"], label: "בסטטוס לא זכינו" };
  if (/זכינו|זכייה|זכה/.test(q)) return { statuses: ["won"], label: "בסטטוס זכינו" };
  if (/בהכנה|ניגשים|מכינים/.test(q)) return { statuses: ["preparing"], label: "בסטטוס ניגשים – בהכנה" };
  if (/בבדיקה|בודקים/.test(q)) return { statuses: ["reviewing"], label: "בסטטוס בבדיקה" };
  if (/הוגש/.test(q)) return { statuses: ["submitted"], label: "בסטטוס הוגש" };
  if (/ארכיון/.test(q)) return { statuses: ["not_bidding"], label: "בארכיון" };
  if (/פעיל/.test(q)) return { statuses: ACTIVE_STATUSES, label: "פעילים" };
  return null;
}

const quote = (s: string) => `"${s.trim()}"`;
const listNames = (items: { name: string }[]) => items.map((t) => `• ${t.name}`).join("\n");

// A request to change something ("סמן את המשימה כבוצעה", "תשנה את הסטטוס"). The assistant is
// read-only, so it says so without reading data or calling the model.
const ACTION =
  /^(?:(?:בבקשה|אנא|נא|אפשר|תוכלי?|תוכלו)\s+)?(?:ת?סמנ?[ןי]?|סמני|ת?שנ[הי]|ת?עדכ[ןנ]י?|ת?מחק[י]?|הוס[ףפ]י?|תוסי[ףפ]י?|ת?צור|תיצור|ת?שלח[י]?|ת?העבר[י]?|תעביר|ת?הקצ[הי]|תקצה|ת?שיי[ךכ]י?|ת?סגור|ת?קבע|ת?בטל)(?:\s|$)|(?:כבוצע|כהושלמ|כסגור)/;
export const ACTION_REPLY =
  "אני יכול רק לענות על שאלות, ולא לשנות דברים במערכת. אפשר לעשות את זה במסך המכרז: סימון \"בוצע\" ושיוך אחראים בלשונית \"משימות\", ושינוי סטטוס מהרשימה שבראש המסך.";

// When the AI path is off (ADR-43), a question the rules do not answer gets this reply from the
// app itself. It names what the assistant can answer, so the user can ask again in those words.
export const NO_AI_REPLY =
  "על השאלה הזו אין לי תשובה מהנתונים במערכת. אני יכול לענות על שאלות על מצב העבודה, למשל:\n" +
  "• משימות: אילו משימות פתוחות או באיחור, ומה משויך לאיש צוות מסוים\n" +
  "• מועדים: מה מועד ההגשה, ואילו מועדים יש השבוע או החודש\n" +
  "• סטטוסים: מה הסטטוס של מכרז, ואילו מכרזים בהכנה\n" +
  "שאלות על תוכן המכרזים (דרישות, סעיפים, תנאים) אפשר לבדוק בינתיים בלשוניות של מסך המכרז.";

export function routeQuestion(input: RouteInput): Route {
  const q = clean(input.question);
  if (ACTION.test(q)) return { kind: "clarify", reply: ACTION_REPLY };
  const words = q.split(" ");
  const tenderIds = new Set(input.tenders.map((t) => t.id));
  const memberIds = new Set(input.members.map((m) => m.id));
  const follow = input.followUp && FOLLOW_UP.test(q) ? input.followUp : null;

  // Which tender: named in the question, else "this tender" or the page, else none (all)
  const allAsked = ALL.test(q);
  const tenderMatches = bestMatches(words, input.tenders);
  const named = q.match(NAMED_TENDER);
  let tenderId: string | null = null;
  let tenderNamed = false;
  if (tenderMatches.length === 1) {
    tenderId = tenderMatches[0].id;
    tenderNamed = true;
  } else if (tenderMatches.length > 1) {
    return {
      kind: "clarify",
      reply: `נמצאו כמה מכרזים מתאימים. לאיזה מהם התכוונת?\n${listNames(tenderMatches)}`,
    };
  } else if (named && !THIS_TENDER.test(q) && !STOP.has(named[1].split(" ")[0])) {
    return { kind: "clarify", reply: `לא נמצא מכרז בשם ${quote(named[1])}. אפשר לבדוק את השם ולשאול שוב.` };
  }
  if (!tenderId && !allAsked) {
    if (THIS_TENDER.test(q) || !follow) tenderId = input.pageTenderId && tenderIds.has(input.pageTenderId) ? input.pageTenderId : null;
    else if (follow.tenderId && tenderIds.has(follow.tenderId)) tenderId = follow.tenderId;
  }
  if (input.pageTenderId && !tenderIds.has(input.pageTenderId) && !tenderNamed && !allAsked && !follow) {
    // Asked from the page of a tender the assistant may not read (for example a real tender
    // while only demo tenders are allowed)
    return { kind: "clarify", reply: "לא נמצא מידע עבור המכרז הזה." };
  }

  // Questions that need the AI. The tender is settled here, so no model call is spent on it.
  if (AI_PATTERN.test(q)) {
    if (tenderId) return { kind: "ai", tenderIds: [tenderId] };
    const active = input.tenders.filter((t) => ACTIVE_STATUSES.includes(t.status));
    const scope = ALL_STATUSES.test(q) ? input.tenders : active;
    return { kind: "ai", tenderIds: scope.length <= MAX_PREFETCH_TENDERS ? scope.map((t) => t.id) : null };
  }

  // Which team member
  const memberMatches = bestMatches(words, input.members);
  let memberId: string | null = memberMatches.length === 1 ? memberMatches[0].id : null;
  if (memberMatches.length > 1) {
    return { kind: "clarify", reply: `נמצאו כמה אנשי צוות מתאימים. למי התכוונת?\n${listNames(memberMatches)}` };
  }
  if (!memberId && (ASSIGNED.test(q) || TASKS_OF_PERSON.test(q))) {
    const person = (q.match(NAMED_PERSON)?.[1] ?? q.match(TASKS_OF_PERSON)?.[1])?.replace(/^ל-?/, "").replace(/[?!.,]+$/, "");
    if (person && !NOT_A_NAME.has(person) && !NOT_A_NAME.has(person.split(" ")[0]) && !readState(person) && !readPeriod(person) && !/^(?:כולם|היום|מחר|השבוע|החודש)$/.test(person)) {
      return { kind: "clarify", reply: `לא נמצא איש צוות בשם ${quote(person)}. אפשר לבדוק את השם ברשימת אנשי הצוות.` };
    }
  }
  if (!memberId && follow?.memberId && memberIds.has(follow.memberId) && !tenderNamed) memberId = follow.memberId;

  const state = readState(q);
  const period = readPeriod(q);
  const allStatuses = ALL_STATUSES.test(q) || Boolean(follow?.allStatuses && !allAsked);

  if (SUBMISSION.test(q)) {
    if (!tenderId) {
      return { kind: "direct", intent: { kind: "deadlines", tenderId: null, period, allStatuses, submissionOnly: true } };
    }
    return { kind: "direct", intent: { kind: "submission", tenderId } };
  }
  if (TASK.test(q) || ASSIGNED.test(q) || (follow?.kind === "tasks" && (state || memberId || tenderNamed || period))) {
    return {
      kind: "direct",
      intent: {
        kind: "tasks",
        tenderId,
        memberId,
        state: state ?? (period ? "open" : follow?.kind === "tasks" ? (follow.state ?? "all") : "all"),
        period,
        allStatuses,
      },
    };
  }
  if (TENDER_LIST.test(q)) {
    const s = readStatuses(q);
    return { kind: "direct", intent: { kind: "tenders", statuses: s?.statuses ?? null, label: s?.label ?? "" } };
  }
  if (STATUS.test(q)) return { kind: "direct", intent: { kind: "status", tenderId: allAsked ? null : tenderId } };
  if (DEADLINES.test(q) || (period && !TASK.test(q))) {
    return { kind: "direct", intent: { kind: "deadlines", tenderId, period, allStatuses, submissionOnly: false } };
  }
  if (follow && (tenderNamed || memberId || state)) {
    if (follow.kind === "status") return { kind: "direct", intent: { kind: "status", tenderId } };
    if (follow.kind === "submission" && tenderId) return { kind: "direct", intent: { kind: "submission", tenderId } };
  }

  // Anything else: the AI, with the data of the tender when one is settled
  if (tenderId) return { kind: "ai", tenderIds: [tenderId] };
  return { kind: "ai", tenderIds: null };
}

// What the next question may take over from this direct answer
export function followUpOf(intent: DirectIntent): FollowUp {
  return {
    kind: intent.kind,
    tenderId: "tenderId" in intent ? intent.tenderId : null,
    memberId: intent.kind === "tasks" ? intent.memberId : null,
    state: intent.kind === "tasks" ? intent.state : null,
    allStatuses: "allStatuses" in intent ? intent.allStatuses : false,
  };
}

// The follow-up as the browser sent it back: only known fields and kinds
export function readFollowUp(value: unknown): FollowUp | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const kinds = ["tasks", "status", "submission", "deadlines", "tenders"];
  const states = ["overdue", "open", "done", "all"];
  if (typeof v.kind !== "string" || !kinds.includes(v.kind)) return null;
  const id = (x: unknown) => (typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x) ? x : null);
  return {
    kind: v.kind as FollowUp["kind"],
    tenderId: id(v.tenderId),
    memberId: id(v.memberId),
    state: typeof v.state === "string" && states.includes(v.state) ? (v.state as TaskState) : null,
    allStatuses: v.allStatuses === true,
  };
}
