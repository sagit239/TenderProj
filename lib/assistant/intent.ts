// Routing of an assistant question (ADR-42, the hybrid assistant; ADR-45, natural questions
// without AI). Pure functions, no database and no model: the question is read with fixed rules,
// and the tender and team member it names are found by their names, and a tender also by its
// number. Operational questions (tasks, statuses, dates, tender lists) are answered by the app
// itself. With the AI path on, questions that need reading and reasoning go to the AI; with it off,
// nothing goes to the AI: the topic of the question is found first, and questions about the
// stored analysis (requirements, issues, clarification questions) are answered from the database.
// When a name or number matches more than one tender, or names nothing, the user is asked.

import { ACTIVE_STATUSES } from "@/lib/tenders";
import type { DeadlineType, IssueCategory, TenderStatus } from "@/lib/types";

export type TaskState = "overdue" | "open" | "done" | "all";
// A period that starts today; days = 0 is today only
// month "whole": the whole current calendar month, past days included ("החודש"); "rest": from
// today to the end of the month ("עד סוף החודש"). date: one day, YYYY-MM-DD, with year 0000 when
// the question gave none (the current year). past: dates that passed. days is used otherwise.
export type Period = { days: number; label: string; month?: "whole" | "rest" | "last"; date?: string; past?: boolean };

// What the stored analysis can answer: one issue category, the requirements summary, all the
// issues, or the suggested clarification questions
export type Topic = IssueCategory | "requirements" | "issues" | "questions";
export const TOPICS: Topic[] = [
  "threshold", "guarantees", "penalties", "liability", "insurance", "payment_terms", "one_sided", "contradictions",
  "requirements", "issues", "questions",
];
const DTYPES: DeadlineType[] = ["submission", "bidders_meeting", "clarification_questions", "closing_meeting", "other"];

export type DirectIntent =
  | {
      kind: "tasks";
      tenderId: string | null;
      memberId: string | null;
      state: TaskState;
      period: Period | null;
      allStatuses: boolean;
      // "מי מטפל בערבות?": only the tasks whose title has these words, when any has
      words?: string[];
      // only the tasks with no one assigned
      unassigned?: boolean;
      // "מי מטפל במשימות?": the tasks grouped by who is assigned, with a count for each
      byAssignee?: boolean;
    }
  | { kind: "status"; tenderId: string | null }
  | { kind: "submission"; tenderId: string }
  | {
      kind: "deadlines";
      tenderId: string | null;
      period: Period | null;
      allStatuses: boolean;
      submissionOnly: boolean;
      // One kind of date ("מתי שאלות ההבהרה"): past dates of that kind are shown too
      dtype?: DeadlineType | null;
    }
  | { kind: "tenders"; statuses: TenderStatus[] | null; label: string }
  // The stored analysis of a tender, read without AI (ADR-45). tenderId null: across tenders.
  // words: the content words of the question ("מחזור"), to show only the matching items when any match
  | { kind: "content"; tenderId: string | null; topic: Topic; allStatuses: boolean; words?: string[] };

// What a follow-up question may take over from the previous direct answer. Sent back by the
// browser as is; every id is checked against the directory before it is used.
export type FollowUp = {
  kind: DirectIntent["kind"];
  tenderId: string | null;
  memberId: string | null;
  state: TaskState | null;
  allStatuses: boolean;
  // The content topic, or the kind of date, of the previous question
  topic?: Topic | DeadlineType | null;
};

export type Route =
  | { kind: "direct"; intent: DirectIntent }
  // followUp: what was asked, so that the answer ("שיבא", a number) continues the same question
  | { kind: "clarify"; reply: string; followUp?: FollowUp | null }
  // AI path off and no rule matched: "not understood", which is not "no such data" (ADR-45)
  // words: searched in the stored analysis of the tender before saying "not understood"
  | { kind: "unknown"; tenderId: string | null; words: string[] }
  // tenderIds: the tenders whose analysis the app sends along (one model call); null: the
  // question covers many tenders, so the model uses the tools
  // nearest: the tender is the active one whose submission deadline is the nearest from today.
  // The app picks it in code (not the model) and sends its analysis (ADR-49)
  | { kind: "ai"; tenderIds: string[] | null; nearest?: boolean };

type Tender = { id: string; name: string; status: TenderStatus; tender_number?: string | null };
type Member = { id: string; name: string };
export type RouteInput = {
  question: string;
  tenders: Tender[];
  members: Member[];
  // The tender page the question was asked from, if any
  pageTenderId: string | null;
  followUp: FollowUp | null;
  // false: the AI path is off, so no question is routed to it (ADR-43, ADR-45)
  aiEnabled?: boolean;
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
  "זאת", "הזאת", "לי", "שלי", "רק", "עוד", "כבר", "בבקשה", "תודה", "מס", "מספר",
  // A second question joined with "ו" ("במכרז, ואילו שאלות…") is not a tender name
  "ואילו", "ואיזה", "ואיזו", "ומה", "ומי", "ומתי", "וכמה", "ואיך", "והאם", "האם",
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
  return scoredMatches(words, items).items;
}
function scoredMatches<T extends { id: string; name: string }>(words: string[], items: T[]): { items: T[]; score: number } {
  const asked = words.filter((w) => !STOP.has(w)).flatMap(variants);
  let best: T[] = [];
  let bestScore = 0;
  for (const item of items) {
    const tokens = tokensOf(item.name);
    // Prefix letters on either side: "שיבא" names "אספקת כפפות לשיבא"
    const score = tokens.filter((t) => variants(t).filter((v, i) => i === 0 || v.length >= 3).some((v) => asked.some((w) => sameWord(w, v)))).length;
    if (score > bestScore) {
      best = [item];
      bestScore = score;
    } else if (score === bestScore && score > 0) {
      best.push(item);
    }
  }
  return { items: best, score: bestScore };
}

// ---- Tender numbers (ADR-44, ADR-45) ----
// Numbers are read from the question as typed, before punctuation is removed, so "0123/2026" and
// "MR-15/2026" stay whole. At least three digits; dates ("13/12/2026") are not numbers.
const DATE_LIKE = /^\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?$/;
const normNum = (s: string) => s.toUpperCase().replace(/\s+/g, "");
// "0123/2026" and "123/2026" are the same number
const noZeros = (s: string) => s.replace(/(^|[^0-9])0+(?=\d)/g, "$1");
const digitCount = (s: string) => s.replace(/\D/g, "").length;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

function numberTokens(raw: string): string[] {
  const found = raw.replace(BIDI, "").match(/(?:[A-Za-z]+[-/]?)?\d[A-Za-z0-9/.-]*/g) ?? [];
  return [...new Set(found.map((t) => normNum(t.replace(/[/.-]+$/, ""))))].filter(
    (t) => digitCount(t) >= 3 && !DATE_LIKE.test(t),
  );
}

// The tenders a number in the question points at: by the tender number field (exact, then
// without leading zeros, then a part of at least 4 digits), or the number written in the name
function numberMatches<T extends Tender>(raw: string, tenders: T[]): { tokens: string[]; matches: T[] } {
  const tokens = numberTokens(raw);
  const hits = new Map<string, T>();
  for (const tok of tokens) {
    const num = (t: T) => (t.tender_number ? normNum(t.tender_number) : "");
    let found = tenders.filter((t) => num(t) === tok);
    if (!found.length) found = tenders.filter((t) => num(t) && noZeros(num(t)) === noZeros(tok));
    const word = new RegExp(`(^|[^A-Z0-9])${escapeRe(tok)}($|[^A-Z0-9])`);
    const inName = tenders.filter((t) => word.test(t.name.toUpperCase()));
    found = [...new Set([...found, ...inName])];
    if (!found.length && digitCount(tok) >= 4) found = tenders.filter((t) => num(t).includes(tok));
    for (const t of found) hits.set(t.id, t);
  }
  return { tokens, matches: [...hits.values()] };
}

// Questions that need reading, judgment or a summary: these go to the AI when it is on
const AI_PATTERN = new RegExp(
  [
    "סיכו[ןנ]", "בעייתי", "הבהר", "סתיר", "סתירה", "סכם", "סיכום", "תקציר", "תמצ", "דריש", "נדרש", "תנאי\\s*ה?סף",
    "ערבו", "ביטוח", "קנס", "תשלום", "(?<!ב)אחריות", "המלצ", "כדאי", "למה", "מדוע", "הסבר", "נתח", "ניתוח",
    "מפרט", "דוגמ", "ניסיון", "מחזור", "תקן", "חוזה", "הסכם", "חשוב", "שאלות", "השווה", "השוואה", "הבדל", "אפשר להגיש",
    "מסמכ", "צריך להכין", "להכין", "לבדוק", "מה כתוב", "מה אומר",
    // Judgment across tenders, also when tasks are asked in the same question (ADR-49)
    "מסוכן", "להתמקד", "עדיף", "לדעתך", "משפטי",
  ].join("|"),
);

const TASK = /משימ|מטל/;
// "מה עוד צריך לעשות?": open tasks
const TODO = /מה\s+(?:עוד\s+)?(?:צריך|נשאר|נותר)\s+(?:עוד\s+)?(?:להכין|לעשות|לבצע|לטפל)|מה\s+(?:ש)?חסר|מה\s+עוד\s+לא|מצב\s+ה?הכנות|איפה\s+אנחנו\s+עומדים|מה\s+(?:ה?)?(?:התקדמות|מצב\s+ה?עבודה)/;
// "מי מטפל בערבות?": the tasks, with who is assigned
// "משימות שלא שויכו": tasks with no one assigned
const UNASSIGNED = /לא\s+(?:שויכ|משויכ|הוקצ|מוקצ)|(?:בלי|ללא|אין\s+להן|אין\s+לה)\s+אחראי|לא\s+מטופל|אף\s+אחד\s+לא/;
const WHO = /מי\s+(?:מטפל|מטפלת|אחראי|אחראית|עושה|מכין|מכינה|אמור|אמורה|צריך|צריכה|מבצע|מבצעת)/;
const ASSIGNED = /משויכ|באחריות|מוטל/;
// "חלוקת המשימות", "כמה משימות לכל אחד": tasks grouped by assignee
const BY_PERSON = /חלוקת\s+ה?משימות|מתחלקות|לכל\s+(?:אחד|אחת|איש\s+צוות|אחראי)|לפי\s+(?:ה?אחראי|ה?אחראים|איש\s+צוות|אנשי\s+ה?צוות)|מי\s+(?:אחראי|אחראית|מטפל|מטפלת|עושה)\s+(?:על\s+|ב)?מה(?:\s|$|[?.!,])/;
// Words of a "who handles ...?" question that ask about tasks in general, not about one subject
const TASK_GENERIC = /^(?:[בלמשהו]{0,2})(?:משימ|מטפל|אחראי|עוש|מכינ|אמור|מבצע|פתוח|איחור|באיחור|הושלמ|סגור|נשאר|כולן|כולם|כל|השונות|השוטפות|שנותר|מה|מכרז|חלוק|מתחלק|לפי|אחד|אחת)/;
// A question about tenders in general ("איזה מכרזים צריך להגיש החודש?"): not about the tender of the screen
// "המכרז שמוגש הכי מוקדם", "המכרז הקרוב להגשה": one tender, chosen by the nearest submission deadline
export const NEAREST =
  /ה?מכרז\s+(?:ה?(?:קרוב|בא)(?:\s+ביותר)?\s+(?:ל|ב)?הגש|ש[^?.,!]{0,30}?(?:הכי\s+(?:מוקדם|קרוב|בקרוב)|ראשון|(?:ה)?קרוב\s+ביותר|בקרוב))/;
const ACROSS = /(?:איזה|אילו|איזו|באיזה|באילו|לאיזה|לאילו)\s+מכרז|ה?מכרז\s+הכי/;
const SUBMISSION = /מועדי?\s+ה?הגשה|(?:הכי\s+)?דחוף|ה?קרוב\s+ביותר|ה?הבא\s+להגשה|תאריך\s+ה?הגשה|מתי\s+(?:ה?הגשה|מגישים|להגיש|צריך\s+להגיש|אפשר\s+להגיש)|עד\s+מתי\s+(?:אפשר\s+|צריך\s+)?להגיש|דד\s?ליין\s+ה?הגשה|(?:^|\s)ה?הגשות(?:\s|$)|(?:^|\s)(?:מגישים|נגיש|להגיש)\s+(?:ה?שבוע|ה?חודש|מחר|היום|בשבוע|בחודש)/;
const DEADLINES = /מועדים|לוח\s+ה?זמנים|דד\s?ליינ|תאריכים|מה\s+קורה|אירועים/;
const STATUS = /סטטוס|באיזה\s+שלב|מה\s+ה?מצב\s+(?:של\s+)?ה?מכרז|מצב\s+ה?מכרזים/;
const TENDER_LIST = /(?:אילו|איזה|כמה|רשימת|רשימה|הצג|הראה|תראה|תציג)\s+(?:\S+\s+){0,3}ה?מכרזים|מכרזים\s+(?:ש|נמצאים|עומדים)|^ה?מכרזים$/;
const ALL = /כל\s+ה?מכרזים|כלל\s+ה?מכרזים|בכל\s+ה|בסך\s+הכל|בכלל/;
// A content question about several tenders ("אילו ערבויות יש במכרזים?")
const MANY = /(?:^|\s)[בלשו]?ה?מכרזים(?:\s|$)/;
const ALL_STATUSES = /ארכיון|כולל|גם\s+ב?מכרזים\s+ש|גם\s+ב?מכרזים\s+לא/;
const FOLLOW_UP = /^(?:ו|ומה|ומי|וכמה|ואילו|ובמכרז|ואצל|ול|ושל|ורק)|(?:^|\s)(?:מהן|מהם|שלה|שלו|שלהן|שלהם|אותן|אותם|רק|ומה|ואיזה|ואילו|ומי|שם|לגבי)(?:\s|$)/;
const THIS_TENDER = /(?:ב|של\s+|ל)?ה?מכרז\s+(?:הזה|הזאת|הנוכחי)/;
// "מכרז X" that names a tender; X is caught to tell the user it was not found
const NAMED_TENDER = /(?:^|\s)(?:ב|של\s+|ל|ש)?מכרז\s+(?!הזה|הזאת|הנוכחי|ש|אחר|כלשהו)(\S+(?:\s+\S+)?)/;
// "משויכות ל-X", "באחריות X": X is caught to tell the user no such team member exists
const NAMED_PERSON = /(?:משויכ\S*|באחריות|מוטלות\s+על)\s+(?:ל-?|ל|על\s+)?(\S+(?:\s+\S+)?)/;
// "המשימות של זבולון": a name after "של" (not a tender: "המשימות של המכרז", "של מכרז הכפפות")
const TASKS_OF_PERSON = /משימ\S*\s+(?:\S+\s+)?של\s+(?!ה?מכרז|כל|ה?צוות|אף)([^\s?!.,]+)/;
const NOT_A_NAME = new Set(["מי", "מישהו", "אף", "אחד", "אף אחד", "לי", "אליי", "אותי", "כל", "צוות", "המשימות", "משימות"]);

// ---- Topics of the stored analysis (ADR-45) ----
// Groups of words and word stems, not fixed sentences. The first matching group wins, so the
// specific categories come before the general "issues" and "requirements".
const TOPIC_RULES: [Topic, RegExp][] = [
  ["contradictions", /סתיר|סתירה|סותר|אי\s*התאמ/],
  ["one_sided", /חד\s*-?\s*צדדי/],
  ["guarantees", /ערבו/],
  ["insurance", /ביטוח/],
  ["penalties", /קנס|פיצוי\S*\s+מוסכ|פיצויים/],
  ["liability", /שיפוי|(?<!ב)אחריות/],
  ["payment_terms", /תשלומ|תשלום|שוטף|הצמד|קיזוז|משלמים|ישלמו/],
  ["threshold", /תנאי\s*ה?סף|להשתתף|השתתפות|להגיש\s+הצעה|לגשת\s+ל?מכרז|(?:^|\s)[וה]?ה?סף(?:\s|$)|כשירות|תנאים\s+מקדמיים|זכא\S*\s+להגיש|מי\s+(?:יכול|רשאי)\s+להגיש|לעמוד\s+ב?תנאי|עומדים\s+ב?תנאי|מותר\s+לנו\s+להגיש|אפשר\s+לגשת/],
  ["questions", /שאל\S*\s+(?:ה?הבהר|למזמין|ששולחים|לשלוח)|הבהרות|מה\s+(?:כדאי|אפשר|צריך|נשאל|נרצה)\s+(?:ל)?שאול|מה\s+לשאול|שאלות\s+מוצעות/],
  ["issues", /בעיית|בעיות|בעיה|סיכו[ןנ]|סכנ|לשים\s+לב|תשומת\s+לב|מלכוד|חריג|מסוכן|נקודות\s+(?:חשובות|קריטיות|רגישות|תורפה)|דגל|מה\s+מדאיג|מה\s+הבעי/],
  ["requirements", /דריש|נדרש|דורש|מבקשים|לספק|לצרף|מצורפ|מסמכ|מה\s+צריך\s+להגיש|סיכום|תקציר|תמצ|על\s+מה\s+ה?מכרז|במה\s+מדובר|ה?מכרז\s+כולל|כולל\s+ה?מכרז|היקף|תקופת|משך\s+ה|כמה\s+זמן\s+ה?(?:חוזה|התקשרות|הסכם)|אורך\s+ה?(?:חוזה|התקשרות)|מפרט|כמויות|פריטים|תנאים|מה\s+(?:יש\s+)?ב?מכרז\s+(?:הזה|הזאת)?$/],
];
export function topicOf(q: string): Topic | null {
  return TOPIC_RULES.find(([, re]) => re.test(q))?.[0] ?? null;
}

// A question about the content of the clarification questions or the meeting, not only its date
const ASK_CONTENT = /הכי|מסוכן|להתמקד|המלצ|עדיף|לדעתך|השווה|כדאי|אילו\s+שאלות|איזה\s+שאלות|מה\s+(?:לשאול|נשאל)|נסח|הצע|סכם|סיכום|בעי|סיכו[ןנ]|למה|מדוע|הסבר/;
// One kind of date, other than submission (which keeps its own rule)
const TIME_WORDS = /מתי|מועד|תאריך|דד\s?ליין|אחרון|אחרונה|עד\s+איזה|באיזה\s+(?:יום|תאריך)|כמה\s+זמן|נשאר\s+עד|נותר\s+עד/;
export function deadlineTypeOf(q: string): DeadlineType | null {
  if (/סגירת\s+(?:ה?)?פינות|פגישת\s+ה?סגירה/.test(q)) return "closing_meeting";
  if (/מפגש|כנס\s+(?:ה?)?(?:מציעים|ספקים)|סיור/.test(q)) return "bidders_meeting";
  if ((/הבהר/.test(q) || /(?:^|\s)(?:ל|ה)?שאול|שאלות/.test(q)) && TIME_WORDS.test(q)) return "clarification_questions";
  return null;
}

function readState(q: string): TaskState | null {
  if (/לא\s+(?:בוצע|הושלמ|נסגר|סגור|גמור)|טרם|פתוח|נשאר|ממתינ|לביצוע|עדיין/.test(q)) {
    if (/איחור|מאחר|פיגור/.test(q)) return "overdue";
    return "open";
  }
  if (/איחור|מאחר|פיגור|עבר\s+ה?מועד|חלף\s+ה?מועד/.test(q)) return "overdue";
  if (/הושלמ|בוצע|גמור|נסגר|סגור|הסתיימ|סיימ/.test(q)) return "done";
  return null;
}

// A date in the question: 03.12.26, 03/12/2026, 3.12.2026, 3-12 (day first). Not part of a longer
// number such as a tender number ("0123/2026", "12/2026")
const DATE_IN_Q = /(^|[^\d./-])(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}|\d{2}))?(?![\d./-]*\d)/;
// "ב-03.12.26": the hyphen after a prefix letter is not part of the date
const dateText = (raw: string) => raw.replace(BIDI, "").replace(/([א-תA-Za-z])-(?=\d)/g, "$1 ");
function readDate(raw: string): { date: string; label: string; text: string } | null {
  const m = dateText(raw).match(DATE_IN_Q);
  if (!m) return null;
  const day = Number(m[2]);
  const month = Number(m[3]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return null;
  const year = m[4] ? (m[4].length === 2 ? 2000 + Number(m[4]) : Number(m[4])) : 0;
  const dd = String(day).padStart(2, "0");
  const mm = String(month).padStart(2, "0");
  return {
    date: `${String(year).padStart(4, "0")}-${mm}-${dd}`,
    label: `בתאריך ${dd}/${mm}${year ? `/${year}` : ""}`,
    text: m[0].slice(m[1].length),
  };
}
// "מועדי הגשה שעברו", "מכרזים שמועד ההגשה שלהם עבר"; not "בחודש שעבר"
const PAST = /(?<!(?:חודש|שבוע)\s(?:ש)?)(?:ש|כבר\s+)?(?:עבר|עברו|חלף|חלפו)(?:\s|$|[?.!,])/;
const SUBMIT_WORD = /הגש|להגיש|מגיש|נגיש/;

function readPeriod(q: string): Period | null {
  if (/חודש\s+(?:ש?עבר|ה?קודם)/.test(q)) return { days: 31, label: "בחודש שעבר", month: "last" };
  if (/עד\s+(?:ל)?סוף\s+ה?חודש/.test(q)) return { days: 31, label: "עד סוף החודש", month: "rest" };
  if (/שבועיים/.test(q)) return { days: 14, label: "בשבועיים הקרובים" };
  if (/(?:ה|ב)?שבוע|7\s+ה?ימים/.test(q)) return { days: 7, label: "בשבוע הקרוב" };
  if (/חודש\s+ה?(?:קרוב|הבא)|30\s+ה?ימים/.test(q)) return { days: 30, label: "בחודש הקרוב" };
  if (/(?:ה|ב)?חודש/.test(q)) return { days: 31, label: "החודש", month: "whole" };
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
const withNumber = (t: Tender) =>
  t.tender_number && !t.name.includes(t.tender_number) ? `${t.name} (מס' ${t.tender_number})` : t.name;
const listNames = (items: { name: string }[]) => items.map((t) => `• ${withNumber(t as Tender)}`).join("\n");

// A request to change something ("סמן את המשימה כבוצעה", "תשנה את הסטטוס"). The assistant is
// read-only, so it says so without reading data or calling the model.
const ACTION =
  /^(?:(?:בבקשה|אנא|נא|אפשר|תוכלי?|תוכלו)\s+)?(?:ת?סמנ?[ןי]?|סמני|ת?שנ[הי]|ת?עדכ[ןנ]י?|ת?מחק[י]?|הוס[ףפ]י?|תוסי[ףפ]י?|ת?צור|תיצור|ת?שלח[י]?|ת?העבר[י]?|תעביר|ת?הקצ[הי]|תקצה|ת?שיי[ךכ]י?|ת?סגור|ת?קבע|ת?בטל)(?:\s|$)|(?:כבוצע|כהושלמ|כסגור)/;
export const ACTION_REPLY =
  "אני יכול רק לענות על שאלות, ולא לשנות דברים במערכת. אפשר לעשות את זה במסך המכרז: סימון \"בוצע\" ושיוך אחראים בלשונית \"משימות\", ושינוי סטטוס מהרשימה שבראש המסך.";

// When the AI path is off (ADR-43, ADR-45), a question the rules did not understand gets this
// reply. It is not "no such data": it says the question was not understood, and what can be asked.
export const NO_AI_REPLY =
  "לא הצלחתי להבין את השאלה. אפשר לשאול במילים אחרות, למשל:\n" +
  "• תוכן המכרז: מה תנאי הסף, מה הדרישות, אילו סעיפים בעייתיים, אילו ערבויות, אילו שאלות הבהרה כדאי לשלוח\n" +
  "• מועדים: מתי מועד ההגשה, מתי שאלות ההבהרה או מפגש המציעים, ואילו מועדים יש השבוע\n" +
  "• משימות: אילו משימות פתוחות או באיחור, ומה משויך לאיש צוות מסוים\n" +
  "• סטטוסים: מה הסטטוס של מכרז, ואילו מכרזים בהכנה\n" +
  "אפשר לציין מכרז לפי השם או המספר שלו. שאלות שדורשות שיקול דעת (למשל \"האם כדאי לגשת\") העוזר לא עונה.";

// Small talk and judgment, with the AI path off: a fitting reply instead of "not understood"
const GREETING = /^(?:שלום|היי|הי|אהלן|בוקר\s+טוב|ערב\s+טוב|צהריים\s+טובים)(?:\s|$)/;
const HELP = /מה\s+אתה\s+(?:יודע|יכול)|במה\s+(?:אתה\s+)?(?:יכול|יודע)|איך\s+(?:אתה\s+)?עובד|(?:^|\s)עזרה(?:\s|$)|מה\s+(?:אפשר|אני\s+יכול|אני\s+יכולה)\s+לשאול/;
const THANKS = /^(?:תודה|תודה\s+רבה|מעולה|יופי|אחלה|סבבה|מצוין|נהדר|הבנתי|אוקיי|אוקי|בסדר)(?:\s|$)/;
const JUDGMENT = /כדאי\s+(?:לנו\s+)?(?:לגשת|להגיש|להשתתף)|האם\s+(?:לגשת|להגיש|להשתתף)|דעתך|(?:אתה\s+)?ממליץ|תמליץ|המלצ|(?:^|\s)למה(?:\s|$)|מדוע|השווה|השוואה|הבדל|סיכוי|נזכה|לזכות/;
export const HELP_REPLY =
  "אני עונה מהנתונים שכבר שמורים במערכת, בלי AI. אפשר לשאול, למשל:\n" +
  "• תוכן המכרז: מה תנאי הסף, מה הדרישות, אילו סעיפים בעייתיים, אילו ערבויות, אילו שאלות הבהרה כדאי לשלוח\n" +
  "• מועדים: מתי מועד ההגשה, מתי שאלות ההבהרה או מפגש המציעים, ואילו מועדים יש השבוע\n" +
  "• משימות: אילו משימות פתוחות או באיחור, מה חסר, ומי מטפל במשימה מסוימת\n" +
  "• סטטוסים: מה הסטטוס של מכרז, ואילו מכרזים בהכנה\n" +
  "אפשר לציין מכרז לפי השם או המספר שלו, או לשאול מתוך מסך המכרז.";
const THANKS_REPLY = "בשמחה. אפשר להמשיך לשאול.";
export const JUDGMENT_REPLY =
  "זו שאלה שדורשת שיקול דעת, ואני עונה רק ממה שכבר שמור במערכת, בלי להסיק מסקנות. מה שיכול לעזור בהחלטה: תנאי הסף, הסעיפים הבעייתיים, הערבויות, ושאלות ההבהרה המוצעות של המכרז.";

// Words that ask, not what is asked about: left out when the question's words are searched
const GENERIC = new Set([
  ...STOP, "האם", "צריך", "צריכים", "צריכה", "אנחנו", "לנו", "אותנו", "שלנו", "אצלנו", "דרישת", "דרישה", "דרישות",
  "הדרישות", "נדרש", "הנדרש", "נדרשת", "הנדרשת", "נדרשים", "דורשים", "תן", "תני", "תראה", "תראי", "בבקשה", "כתוב",
  "אומר", "לגבי", "משהו", "המכרז", "במכרז", "למכרז", "הזה", "הזאת", "שם", "פה", "כאן", "איפה", "מתי", "כמה", "יש",
  "אפשר", "לדעת", "רוצה", "רוצים", "מעניין", "ספר", "תספר", "הסבר", "מידע", "פרטים", "בנושא", "נושא", "קשור", "שקשור",
]);
// The content words of a question: what to look for in the stored texts
export function keywordsOf(q: string): string[] {
  return [...new Set(q.split(" ").filter((w) => w.length >= 3 && !GENERIC.has(w) && !/^\d/.test(w)))];
}

const WHICH_TENDER = "על איזה מכרז? אפשר לכתוב את השם או את המספר שלו, או לשאול מתוך מסך המכרז.";

// What the question asks, without its tender: kept when the user is asked which tender is meant,
// so that the answer ("שיבא", a number) continues the same question
function askedOf(q: string, ai: boolean): FollowUp | null {
  const base = { tenderId: null, memberId: null, state: null, allStatuses: ALL_STATUSES.test(q) };
  const dtype = deadlineTypeOf(q);
  if (dtype) return { ...base, kind: "deadlines", topic: dtype };
  if (SUBMISSION.test(q)) return { ...base, kind: "submission" };
  if (TASK.test(q) || TODO.test(q)) return { ...base, kind: "tasks", state: readState(q) ?? (TODO.test(q) ? "open" : null) };
  const topic = ai ? null : topicOf(q);
  if (topic) return { ...base, kind: "content", topic };
  if (STATUS.test(q)) return { ...base, kind: "status" };
  return null;
}

export function routeQuestion(input: RouteInput): Route {
  const ai = input.aiEnabled !== false;
  const q = clean(input.question);
  if (ACTION.test(q)) return { kind: "clarify", reply: ACTION_REPLY };
  // A date ("03.12.26") is a date, not a tender number or a word of a tender name
  const asked = readDate(input.question);
  const undated = asked ? dateText(input.question).replace(asked.text, " ") : input.question;
  const words = (asked ? clean(undated) : q).split(" ");
  const tenderIds = new Set(input.tenders.map((t) => t.id));
  const memberIds = new Set(input.members.map((m) => m.id));
  const follow = input.followUp && FOLLOW_UP.test(q) ? input.followUp : null;
  // The previous answer even without a follow-up word: only fills a gap (no tender for a content
  // question, or the answer to "which tender?")
  const previous = input.followUp;

  // Which tender: by number, else named in the question, else "this tender" or the page, else none
  const allAsked = ALL.test(q);
  const byNumber = numberMatches(undated, input.tenders);
  const named0 = scoredMatches(words, input.tenders);
  // One shared word ("ניסיון" in "יש דרישת ניסיון?") does not move a question away from the tender
  // of the screen or of the conversation; a number, "מכרז X", a follow-up word or more words do
  const context = (input.pageTenderId && tenderIds.has(input.pageTenderId)) || (previous?.tenderId && tenderIds.has(previous.tenderId));
  // Nor does it pin a question that compares tenders ("איזה מכרז הכי מסוכן עבורנו?": "עבורנו" is not
  // the "עבור" of a tender's name), ADR-49
  const weak =
    named0.score === 1 &&
    ((context && !follow && !/(?:^|\s)[בלשו]?ה?מכרז(?:\s|$)/.test(q)) || ACROSS.test(q) || NEAREST.test(q));
  const tenderMatches = byNumber.matches.length ? byNumber.matches : weak ? [] : named0.items;
  const named = q.match(NAMED_TENDER);
  let tenderId: string | null = null;
  let tenderNamed = false;
  if (tenderMatches.length === 1) {
    tenderId = tenderMatches[0].id;
    tenderNamed = true;
  } else if (tenderMatches.length > 1) {
    return {
      kind: "clarify",
      reply: `נמצאו כמה מכרזים מתאימים. לאיזה מהם התכוונת? אפשר לכתוב את השם או את המספר.\n${listNames(tenderMatches)}`,
      followUp: askedOf(q, ai),
    };
  } else if (byNumber.tokens.some((t) => digitCount(t) >= 5)) {
    const number = byNumber.tokens.find((t) => digitCount(t) >= 5)!;
    return { kind: "clarify", reply: `לא נמצא מכרז עם המספר ${number}. אפשר לבדוק את המספר או לכתוב את שם המכרז.`, followUp: askedOf(q, ai) };
  } else if (named && !THIS_TENDER.test(q) && !ACROSS.test(q) && !NEAREST.test(q) && !STOP.has(named[1].split(" ")[0])) {
    return { kind: "clarify", reply: `לא נמצא מכרז בשם ${quote(named[1])}. אפשר לבדוק את השם ולשאול שוב.`, followUp: askedOf(q, ai) };
  }
  // A question about tenders in general wins over the tender of the screen or the conversation
  const pastAsked = PAST.test(q) && SUBMIT_WORD.test(q);
  const nearest = !tenderNamed && NEAREST.test(q);
  const across = !tenderNamed && !THIS_TENDER.test(q) && (nearest || allAsked || MANY.test(q) || ACROSS.test(q) || ((Boolean(asked) || pastAsked || /(?:ה|ב)?חודש/.test(q)) && SUBMIT_WORD.test(q)));
  if (!tenderId && !across) {
    if (THIS_TENDER.test(q) || !follow) tenderId = input.pageTenderId && tenderIds.has(input.pageTenderId) ? input.pageTenderId : null;
    else if (follow.tenderId && tenderIds.has(follow.tenderId)) tenderId = follow.tenderId;
  }
  if (input.pageTenderId && !tenderIds.has(input.pageTenderId) && !tenderNamed && !across && !follow) {
    // Asked from the page of a tender the assistant may not read (for example a real tender
    // while only demo tenders are allowed)
    return { kind: "clarify", reply: "לא נמצא מידע עבור המכרז הזה." };
  }

  // Questions that need the AI, when it is on. The tender is settled here, so no model call is
  // spent on it.
  // "When is the clarification deadline?" is a date, answered directly even when the AI is on;
  // what to ask in the clarification questions still goes to the AI
  // Tasks and who handles them ("מי מטפל בערבות?", "אילו משימות חשובות פתוחות?") stay direct too
  const whenOnly = Boolean(deadlineTypeOf(q)) && !ASK_CONTENT.test(q);
  const tasksOnly = (TASK.test(q) || WHO.test(q)) && !ASK_CONTENT.test(q);
  if (ai && AI_PATTERN.test(q) && !whenOnly && !tasksOnly) {
    if (nearest) return { kind: "ai", tenderIds: null, nearest: true };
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
  const unassigned = UNASSIGNED.test(q);
  if (!memberId && !unassigned && (ASSIGNED.test(q) || TASKS_OF_PERSON.test(q))) {
    const person = (q.match(NAMED_PERSON)?.[1] ?? q.match(TASKS_OF_PERSON)?.[1])?.replace(/^ל-?/, "").replace(/[?!.,]+$/, "");
    if (person && !NOT_A_NAME.has(person) && !NOT_A_NAME.has(person.split(" ")[0]) && !readState(person) && !readPeriod(person) && !/^(?:כולם|היום|מחר|השבוע|החודש)$/.test(person)) {
      return { kind: "clarify", reply: `לא נמצא איש צוות בשם ${quote(person)}. אפשר לבדוק את השם ברשימת אנשי הצוות.` };
    }
  }
  if (!memberId && follow?.memberId && memberIds.has(follow.memberId) && !tenderNamed) memberId = follow.memberId;

  const state = readState(q);
  const period: Period | null = asked
    ? { days: 0, label: asked.label, date: asked.date }
    : pastAsked
      ? { days: 0, label: "שעברו", past: true }
      : readPeriod(q);
  const allStatuses = ALL_STATUSES.test(q) || Boolean(follow?.allStatuses && !allAsked);
  const topic = ai ? null : topicOf(q);
  const dtype = deadlineTypeOf(q);
  // A content question or a kind of date with no tender in it: the tender of the conversation
  if (!tenderId && !across && (topic || dtype) && previous?.tenderId && tenderIds.has(previous.tenderId)) {
    tenderId = previous.tenderId;
  }

  const kw = keywordsOf(q);
  const content = (t: Topic, id: string | null): Route => {
    if (id) return { kind: "direct", intent: { kind: "content", tenderId: id, topic: t, allStatuses, ...(kw.length ? { words: kw } : {}) } };
    // Across tenders: the issues of a category, not the requirements summaries (too long)
    if ((allAsked || MANY.test(q)) && t !== "requirements") {
      return { kind: "direct", intent: { kind: "content", tenderId: null, topic: t, allStatuses } };
    }
    if (input.tenders.length === 1) return { kind: "direct", intent: { kind: "content", tenderId: input.tenders[0].id, topic: t, allStatuses } };
    return { kind: "clarify", reply: WHICH_TENDER, followUp: { kind: "content", tenderId: null, memberId: null, state: null, allStatuses, topic: t } };
  };
  const dated = (d: DeadlineType, id: string | null): Route => ({
    kind: "direct",
    intent: { kind: "deadlines", tenderId: id, period, allStatuses, submissionOnly: false, dtype: d },
  });

  if (dtype) return dated(dtype, tenderId);
  // Submission dates of a day, of this month, or that passed: across the tenders, unless one was named
  if (!tenderId && period && (period.date || period.past || period.month) && SUBMIT_WORD.test(q)) {
    return { kind: "direct", intent: { kind: "deadlines", tenderId: null, period, allStatuses, submissionOnly: true } };
  }
  if (SUBMISSION.test(q)) {
    if (!tenderId) {
      return { kind: "direct", intent: { kind: "deadlines", tenderId: null, period, allStatuses, submissionOnly: true } };
    }
    return { kind: "direct", intent: { kind: "submission", tenderId } };
  }
  const who = (WHO.test(q) || BY_PERSON.test(q)) && !memberId;
  // "משימות דחופות": open tasks due within a week
  const urgent = /דחופ|בהקדם/.test(q) && !period ? { days: 7, label: "בשבוע הקרוב" } : null;
  if (TASK.test(q) || TODO.test(q) || ASSIGNED.test(q) || who || unassigned || (follow?.kind === "tasks" && (state || memberId || tenderNamed || period))) {
    const taskWords = who && !BY_PERSON.test(q) ? keywordsOf(q).filter((w) => !TASK_GENERIC.test(w) && !readState(w) && !readPeriod(w)) : [];
    // "מי מטפל במשימות הפתוחות?": no subject was asked, so who handles what, open tasks by default
    const byAssignee = who && !taskWords.length && !unassigned;
    return {
      kind: "direct",
      intent: {
        kind: "tasks",
        tenderId,
        memberId,
        state: state ?? (TODO.test(q) || period || urgent || byAssignee ? "open" : follow?.kind === "tasks" ? (follow.state ?? "all") : "all"),
        period: period ?? urgent,
        allStatuses,
        ...(taskWords.length ? { words: taskWords } : {}),
        ...(unassigned ? { unassigned: true } : {}),
        ...(byAssignee ? { byAssignee: true } : {}),
      },
    };
  }
  if (topic) return content(topic, tenderId);
  if (TENDER_LIST.test(q)) {
    const s = readStatuses(q);
    return { kind: "direct", intent: { kind: "tenders", statuses: s?.statuses ?? null, label: s?.label ?? "" } };
  }
  if (STATUS.test(q)) return { kind: "direct", intent: { kind: "status", tenderId: allAsked ? null : tenderId } };
  if (DEADLINES.test(q) || (period && !TASK.test(q))) {
    return { kind: "direct", intent: { kind: "deadlines", tenderId, period, allStatuses, submissionOnly: false } };
  }

  // A follow-up ("ובמכרז שיבא?"), or the answer to "which tender?" ("שיבא", a number): the
  // previous question again, for the tender now named
  const cont = follow && (tenderNamed || memberId || state) ? follow : tenderNamed && previous ? previous : null;
  // "ובאיזו שעה?" after a date: the same date again (the answer has the time)
  if (follow && (follow.kind === "deadlines" || follow.kind === "submission") && /שעה|תאריך|מתי|יום|איפה/.test(q)) {
    const t = follow.topic;
    if (follow.kind === "submission" && tenderId) return { kind: "direct", intent: { kind: "submission", tenderId } };
    if (t && (DTYPES as string[]).includes(t)) return dated(t as DeadlineType, tenderId);
  }
  if (cont) {
    const t = cont.topic;
    if (cont.kind === "status") return { kind: "direct", intent: { kind: "status", tenderId } };
    if (cont.kind === "submission" && tenderId) return { kind: "direct", intent: { kind: "submission", tenderId } };
    if (cont.kind === "deadlines" && t && (DTYPES as string[]).includes(t)) return dated(t as DeadlineType, tenderId);
    if (cont.kind === "content" && !ai && t && (TOPICS as string[]).includes(t)) return content(t as Topic, tenderId);
    if (cont.kind === "tasks" && tenderNamed) {
      return { kind: "direct", intent: { kind: "tasks", tenderId, memberId, state: cont.state ?? "all", period, allStatuses } };
    }
  }

  // Anything else: the AI when it is on, with the data of the tender when one is settled.
  // Without it: "not understood", with links to the tender when there is one.
  if (!ai) {
    if (JUDGMENT.test(q)) return { kind: "clarify", reply: JUDGMENT_REPLY };
    if (HELP.test(q) || (GREETING.test(q) && kw.length <= 1)) return { kind: "clarify", reply: HELP_REPLY };
    if (THANKS.test(q)) return { kind: "clarify", reply: THANKS_REPLY };
    return { kind: "unknown", tenderId, words: kw };
  }
  if (nearest) return { kind: "ai", tenderIds: null, nearest: true };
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
    topic: intent.kind === "content" ? intent.topic : intent.kind === "deadlines" ? (intent.dtype ?? null) : null,
  };
}

// The follow-up as the browser sent it back: only known fields and kinds
export function readFollowUp(value: unknown): FollowUp | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const kinds = ["tasks", "status", "submission", "deadlines", "tenders", "content"];
  const states = ["overdue", "open", "done", "all"];
  if (typeof v.kind !== "string" || !kinds.includes(v.kind)) return null;
  const id = (x: unknown) => (typeof x === "string" && /^[0-9a-f-]{36}$/i.test(x) ? x : null);
  const topics: string[] = [...TOPICS, ...DTYPES];
  return {
    kind: v.kind as FollowUp["kind"],
    tenderId: id(v.tenderId),
    memberId: id(v.memberId),
    state: typeof v.state === "string" && states.includes(v.state) ? (v.state as TaskState) : null,
    allStatuses: v.allStatuses === true,
    topic: typeof v.topic === "string" && topics.includes(v.topic) ? (v.topic as Topic | DeadlineType) : null,
  };
}
