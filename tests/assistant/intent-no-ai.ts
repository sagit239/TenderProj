// ADR-45: routing with the AI path off. Natural Hebrew questions, in many phrasings, must reach a
// direct answer from the stored data (operational or the saved analysis), a clarification, or
// "not understood"; never the AI. Also tender numbers (leading zeros, slashes), ambiguity, the
// tender of the page and of the conversation, and follow-ups. Offline, invented names.
import { routeQuestion, readFollowUp, followUpOf, type FollowUp, type Route } from "@/lib/assistant/intent";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, got?: unknown) => {
  c ? pass++ : fail++;
  console.log(c ? "PASS" : "FAIL", n, c ? "" : JSON.stringify(got));
};
const FIRE = "11111111-1111-4111-8111-111111111111";
const SHEBA = "22222222-2222-4222-8222-222222222222";
const SLASH = "33333333-3333-4333-8333-333333333333";
const LAB27 = "44444444-4444-4444-8444-444444444444";
const LAB28 = "55555555-5555-4555-8555-555555555555";
const HIDDEN = "66666666-6666-4666-8666-666666666666";
const DANA = "77777777-7777-4777-8777-777777777777";
const tenders = [
  { id: FIRE, name: "חחי - התקשרות לרכישת רכב כיבוי עבור תחנות כוח, מכרז מס' 10408154", status: "reviewing" as const, tender_number: null },
  { id: SHEBA, name: "דמו - אספקת כפפות לשיבא", status: "preparing" as const, tender_number: "10003607" },
  { id: SLASH, name: "דמו - ציוד מגן אישי", status: "preparing" as const, tender_number: "0123/2026" },
  { id: LAB27, name: "דמו - מכשור מעבדה צפון", status: "not_bidding" as const, tender_number: "MR-15/2027" },
  { id: LAB28, name: "דמו - מכשור מעבדה דרום", status: "preparing" as const, tender_number: "MR-16/2027" },
];
const members = [{ id: DANA, name: "דנה כהן" }];
const ask = (question: string, opts: { page?: string | null; follow?: FollowUp | null } = {}): Route =>
  routeQuestion({ question, tenders, members, pageTenderId: opts.page ?? null, followUp: opts.follow ?? null, aiEnabled: false });
const intent = (r: Route) => (r.kind === "direct" ? r.intent : null);
const content = (r: Route, topic: string, tenderId: string | null) => {
  const i = intent(r);
  return i?.kind === "content" && i.topic === topic && i.tenderId === tenderId;
};
const dated = (r: Route, dtype: string, tenderId: string | null) => {
  const i = intent(r);
  return i?.kind === "deadlines" && i.dtype === dtype && i.tenderId === tenderId;
};

// ---- The two questions from Production ----
ok("threshold of the fire-truck tender by name+number", content(ask("מה תנאי הסף של מכרז חחי 10408154"), "threshold", FIRE), ask("מה תנאי הסף של מכרז חחי 10408154"));
ok("clarification date from the tender page", dated(ask("מתי צריך להגיש שאלות הבהרה", { page: FIRE }), "clarification_questions", FIRE), ask("מתי צריך להגיש שאלות הבהרה", { page: FIRE }));

// ---- Content of the analysis, many phrasings, from the tender page ----
const onPage: [string, string][] = [
  ["מה תנאי הסף?", "threshold"],
  ["אילו תנאי סף יש במכרז הזה", "threshold"],
  ["האם אנחנו עומדים בתנאי הסף?", "threshold"],
  ["מי רשאי להגיש הצעה?", "threshold"],
  ["תן לי את תנאי ה סף", "threshold"],
  ["מה הדרישות?", "requirements"],
  ["מה דורשים מאיתנו במכרז", "requirements"],
  ["מה נדרש להגשה?", "requirements"],
  ["אילו מסמכים צריך לצרף?", "requirements"],
  ["תן לי סיכום של המכרז", "requirements"],
  ["על מה המכרז?", "requirements"],
  ["מה היקף ההתקשרות", "requirements"],
  ["אילו סעיפים בעייתיים יש?", "issues"],
  ["מה הסיכונים במכרז?", "issues"],
  ["יש משהו שצריך לשים לב אליו?", "issues"],
  ["מה הבעיות במכרז הזה", "issues"],
  ["איזו ערבות צריך?", "guarantees"],
  ["מה גובה ערבות ההגשה", "guarantees"],
  ["יש ערבות ביצוע?", "guarantees"],
  ["מה דרישות הביטוח?", "insurance"],
  ["יש קנסות?", "penalties"],
  ["מה הפיצויים המוסכמים", "penalties"],
  ["מה תנאי התשלום?", "payment_terms"],
  ["תוך כמה זמן משלמים", "payment_terms"],
  ["יש סעיפים חד צדדיים?", "one_sided"],
  ["יש סתירות בין המסמכים?", "contradictions"],
  ["מה האחריות שלנו לפי החוזה", "liability"],
  ["אילו שאלות הבהרה כדאי לשלוח?", "questions"],
  ["מה כדאי לשאול את המזמין?", "questions"],
  ["תציע שאלות הבהרה", "questions"],
];
for (const [q, topic] of onPage) ok(`page: "${q}" → ${topic}`, content(ask(q, { page: FIRE }), topic, FIRE), ask(q, { page: FIRE }));

// ---- Dates by kind ----
const dates: [string, string][] = [
  ["עד מתי אפשר לשלוח שאלות הבהרה?", "clarification_questions"],
  ["מה המועד האחרון לשאלות הבהרה", "clarification_questions"],
  ["מתי צריך לשאול שאלות?", "clarification_questions"],
  ["מתי מפגש המציעים?", "bidders_meeting"],
  ["יש כנס מציעים?", "bidders_meeting"],
  ["מתי הסיור?", "bidders_meeting"],
  ["מתי פגישת סגירת פינות", "closing_meeting"],
];
for (const [q, d] of dates) ok(`page: "${q}" → ${d}`, dated(ask(q, { page: FIRE }), d, FIRE), ask(q, { page: FIRE }));
{
  const r = intent(ask("מתי צריך להגיש את ההצעה?", { page: FIRE }));
  ok("submission still its own rule", r?.kind === "submission" && r.tenderId === FIRE, r);
}
{
  const r = ask("מתי שאלות ההבהרה בכל המכרזים?");
  ok("clarification dates across tenders", dated(r, "clarification_questions", null), r);
}

// ---- Operational questions still direct; words that used to go to the AI ----
{
  const r = intent(ask("אילו משימות חשובות פתוחות?", { page: FIRE }));
  ok("'חשובות' no longer blocks a task question", r?.kind === "tasks" && r.state === "open", r);
}
{
  const r = intent(ask("מה עוד צריך לעשות?", { page: FIRE }));
  ok("'what is left to do' → open tasks", r?.kind === "tasks" && r.state === "open" && r.tenderId === FIRE, r);
}
{
  const r = intent(ask("אילו משימות באיחור?"));
  ok("overdue tasks, all tenders", r?.kind === "tasks" && r.state === "overdue" && r.tenderId === null, r);
}
{
  const r = intent(ask("מה הסטטוס של 10408154"));
  ok("status by the number in the name", r?.kind === "status" && r.tenderId === FIRE, r);
}

// ---- Tender numbers ----
{
  const r = intent(ask("מה מועד ההגשה של 10003607?"));
  ok("number from the number field", r?.kind === "submission" && r.tenderId === SHEBA, r);
}
ok("number with a slash", content(ask("מה תנאי הסף של מכרז 0123/2026?"), "threshold", SLASH), ask("מה תנאי הסף של מכרז 0123/2026?"));
ok("number without its leading zero", content(ask("מה הדרישות ב-123/2026"), "requirements", SLASH), ask("מה הדרישות ב-123/2026"));
ok("number with letters and a dash", content(ask("אילו ערבויות במכרז MR-16/2027"), "guarantees", LAB28), ask("אילו ערבויות במכרז MR-16/2027"));
ok("part of a number (4+ digits)", content(ask("סיכונים במכרז 3607"), "issues", SHEBA), ask("סיכונים במכרז 3607"));
{
  const r = ask("מה תנאי הסף של מכרז 99999999");
  ok("unknown number → says the number was not found", r.kind === "clarify" && /לא נמצא מכרז עם המספר 99999999/.test(r.reply), r);
}
{
  const r = ask("מה המועדים ב-13/12/2026?");
  ok("a date is not taken for a tender number", !(r.kind === "clarify" && /המספר/.test(r.reply)), r);
}

// ---- Several matching tenders: ask, and continue with the answer ----
{
  const r = ask("מה תנאי הסף במכרז מכשור מעבדה?");
  ok("ambiguous name → clarify with both", r.kind === "clarify" && /צפון/.test(r.reply) && /דרום/.test(r.reply) && /MR-15\/2027/.test(r.reply), r);
  const f = r.kind === "clarify" ? r.followUp ?? null : null;
  ok("the clarification keeps the topic", f?.kind === "content" && f.topic === "threshold", f);
  const next = ask("דרום", { follow: readFollowUp(JSON.parse(JSON.stringify(f))) });
  ok("answer 'דרום' continues the threshold question", content(next, "threshold", LAB28), next);
  const byNum = ask("MR-15/2027", { follow: f });
  ok("answer by number continues too", content(byNum, "threshold", LAB27), byNum);
}
{
  const r = ask("מה הדרישות?");
  ok("content question with no tender → which tender?", r.kind === "clarify" && /על איזה מכרז/.test(r.reply), r);
  const next = ask("שיבא", { follow: r.kind === "clarify" ? r.followUp ?? null : null });
  ok("…and the answer continues it", content(next, "requirements", SHEBA), next);
}
{
  const r = ask("אילו ערבויות יש במכרזים?");
  ok("guarantees across tenders", content(r, "guarantees", null), r);
}
{
  const r = ask("מה הדרישות בכל המכרזים?");
  ok("requirements across tenders → asks for one tender", r.kind === "clarify", r);
}

// ---- Follow-ups keep the tender and the topic of the conversation ----
{
  const first = intent(ask("מה תנאי הסף של מכרז שיבא?"))!;
  const f = followUpOf(first);
  const r1 = ask("ומה עם הערבויות?", { follow: f });
  ok("follow-up: new topic, same tender", content(r1, "guarantees", SHEBA), r1);
  const r2 = ask("ומה לגבי הביטוח", { follow: f });
  ok("follow-up 'לגבי': insurance, same tender", content(r2, "insurance", SHEBA), r2);
  const r3 = ask("ובמכרז 0123/2026?", { follow: f });
  ok("follow-up: same topic, other tender (number)", content(r3, "threshold", SLASH), r3);
  const r4 = ask("מתי שאלות ההבהרה?", { follow: f });
  ok("no tender named: the tender of the conversation", dated(r4, "clarification_questions", SHEBA), r4);
  const d = intent(r4)!;
  const r5 = ask("ובמכרז ציוד מגן?", { follow: followUpOf(d) });
  ok("follow-up of a date kind, other tender", dated(r5, "clarification_questions", SLASH), r5);
}
{
  // The page tender comes before the conversation's tender when there is no follow-up word
  const f = followUpOf(intent(ask("מה תנאי הסף של מכרז שיבא?"))!);
  const r = ask("מה הסיכונים?", { page: FIRE, follow: f });
  ok("page context wins without a follow-up word", content(r, "issues", FIRE), r);
}
ok("readFollowUp drops an unknown topic", readFollowUp({ kind: "content", topic: "x", tenderId: null, memberId: null, state: null, allStatuses: false })?.topic === null);

// ---- Not understood vs. no data ----
{
  const r = ask("ספר לי בדיחה");
  ok("not understood → unknown, never AI", r.kind === "unknown" && r.tenderId === null, r);
}
{
  const r = ask("ספר לי בדיחה", { page: FIRE });
  ok("not understood on a tender page → unknown with that tender and its words", r.kind === "unknown" && r.tenderId === FIRE && r.words.includes("בדיחה"), r);
}
{
  const r = ask("מה דעתך?", { page: FIRE });
  ok("opinion → the judgment reply", r.kind === "clarify" && /שיקול דעת/.test(r.reply), r);
}

// ---- Found in free-form testing (13.12) ----
{
  const r = ask("יש דרישת ניסיון?", { page: SHEBA });
  // "ניסיון" is no tender's name here; the rule is checked with a tender whose name has the word
  ok("experience question → requirements of the page tender", content(r, "requirements", SHEBA), r);
  const withNameWord = routeQuestion({ question: "יש דרישת ניסיון?", tenders: [...tenders, { id: HIDDEN, name: "בדיקה – כישלון וניסיון חוזר", status: "preparing", tender_number: null }], members, pageTenderId: SHEBA, followUp: null, aiEnabled: false });
  ok("one shared name word does not override the page tender", content(withNameWord, "requirements", SHEBA), withNameWord);
  const i = intent(r);
  ok("…and carries the word to filter by", i?.kind === "content" && (i.words ?? []).includes("ניסיון"), i);
}
{
  const r = intent(ask("תראה לי את כל המכרזים"));
  ok("'show me all the tenders' → tender list", r?.kind === "tenders", r);
}
{
  const r = intent(ask("איזה מכרזים מגישים החודש?"));
  ok("'which tenders do we submit this month' → submission dates, this calendar month", r?.kind === "deadlines" && r.submissionOnly && r.period?.month === "whole", r);
}
ok("'what do we need to take part' → threshold", content(ask("מה צריך כדי להשתתף?", { page: FIRE }), "threshold", FIRE), ask("מה צריך כדי להשתתף?", { page: FIRE }));
ok("'how long is the contract' → requirements", content(ask("כמה זמן החוזה?", { page: FIRE }), "requirements", FIRE), ask("כמה זמן החוזה?", { page: FIRE }));
{
  const r = intent(ask("מי מטפל בערבות?", { page: FIRE }));
  ok("'who handles the guarantee' → tasks filtered by the word", r?.kind === "tasks" && r.tenderId === FIRE && (r.words ?? []).some((w) => w.includes("ערבות")), r);
}
for (const q of ["מה מצב ההכנות", "תעשה לי רשימה של מה שחסר", "מה עוד לא בוצע?"]) {
  const r = intent(ask(q, { page: FIRE }));
  ok(`"${q}" → open tasks`, r?.kind === "tasks" && r.state === "open", r);
}
{
  const r = ask("צריך תו תקן?", { page: FIRE });
  ok("'need a standard mark?' → searched in the analysis (unknown with words)", r.kind === "unknown" && r.words.includes("תקן"), r);
}
{
  const f = followUpOf(intent(ask("מתי מפגש מציעים", { page: FIRE }))!);
  const r = ask("ובאיזו שעה?", { page: FIRE, follow: f });
  ok("'and at what time?' → the same date again", dated(r, "bidders_meeting", FIRE), r);
}
for (const [q, re] of [["שלום, מה אתה יודע לעשות?", /אני עונה מהנתונים/], ["תודה", /בשמחה/], ["האם כדאי לגשת?", /שיקול דעת/]] as [string, RegExp][]) {
  const r = ask(q, { page: FIRE });
  ok(`"${q}" → fitting reply`, r.kind === "clarify" && re.test(r.reply), r);
}
{
  const r = ask("שלום, מה תנאי הסף?", { page: FIRE });
  ok("greeting with a question → the question", content(r, "threshold", FIRE), r);
}
{
  const r = ask("האם כדאי לגשת?", { page: FIRE });
  ok("judgment question → not answered by AI", r.kind !== "ai", r);
}

// ---- Permissions and read-only ----
{
  const r = ask("מה תנאי הסף?", { page: HIDDEN });
  ok("page of a tender the assistant may not read", r.kind === "clarify" && /לא נמצא מידע/.test(r.reply), r);
}
{
  const r = ask("תשנה את הסטטוס לבהכנה");
  ok("change request still refused", r.kind === "clarify" && /רק לענות/.test(r.reply), r);
}

// ---- Nothing goes to the AI with it off ----
{
  const many = [...onPage.map(([q]) => q), ...dates.map(([q]) => q), "ספר לי בדיחה", "השווה בין המכרזים", "למה כדאי לגשת", "מה כתוב בסעיף 4"];
  const toAi = many.filter((q) => ask(q).kind === "ai" || ask(q, { page: FIRE }).kind === "ai");
  ok("no question is routed to the AI", toAi.length === 0, toAi);
}

{
  const r = intent(ask("מה המכרז הכי דחוף?"));
  ok("'most urgent tender' → coming submission dates", r?.kind === "deadlines" && r.submissionOnly, r);
}
{
  const r = intent(ask("יש משימות שלא שויכו?", { page: FIRE }));
  ok("'tasks not assigned' → tasks without assignee", r?.kind === "tasks" && r.unassigned === true && r.tenderId === FIRE, r);
}
{
  const r = intent(ask("מה ההבדל בין מועדי ההגשה?", { page: FIRE }));
  ok("'difference between submission dates' → the submission dates", r?.kind === "submission" && r.tenderId === FIRE, r);
}
{
  const r = intent(ask("אילו תקנים נדרשים?", { page: FIRE }));
  ok("'which standards' → requirements with the word", r?.kind === "content" && (r.words ?? []).includes("תקנים"), r);
}

{
  const r = intent(ask("יש משימות דחופות?"));
  ok("'urgent tasks' → open tasks due within a week", r?.kind === "tasks" && r.state === "open" && r.period?.days === 7, r);
}

// Production acceptance (13.12): questions across tenders win over the tender of the screen,
// and general words of a "who handles" question are not searched in the task titles
for (const q of ["איזה מכרזים צריך להגיש החודש?", "אילו מכרזים מגישים החודש?", "איזה מכרז צריך להגיש החודש?", "מה מגישים החודש בכל המכרזים?", "מה המכרז הכי דחוף?"]) {
  const r = intent(ask(q, { page: FIRE }));
  ok(`'${q}' from a tender page → submission dates of all tenders`, r?.kind === "deadlines" && r.tenderId === null && r.submissionOnly, r);
}
{
  const r = intent(ask("איזה מכרזים צריך להגיש החודש?", { page: FIRE }));
  ok("'this month' is the calendar month", r?.kind === "deadlines" && r.period?.month === "whole", r);
  const n = intent(ask("מה מגישים בחודש הקרוב?"));
  ok("'next month' stays 30 days", n?.kind === "deadlines" && n.period?.days === 30 && !n.period?.month, n);
}
{
  const r = intent(ask("מתי צריך להגיש?", { page: FIRE }));
  ok("'when do we submit' on a page → still that tender", r?.kind === "submission" && r.tenderId === FIRE, r);
  const t = intent(ask("מה תנאי הסף במכרזים?", { page: FIRE }));
  ok("'threshold in the tenders' on a page → across tenders", t?.kind === "content" && t.tenderId === null, t);
}
for (const q of ["מי מטפל במשימות הפתוחות?", "מי אחראי על המשימות?", "מי מטפל במה?", "מי עושה מה?", "איך מתחלקות המשימות?", "כמה משימות יש לכל אחד?", "חלוקת המשימות לפי אחראים", "מי אחראי על המשימות שנשארו?"]) {
  const r = intent(ask(q, { page: FIRE }));
  ok(`'${q}' → open tasks by assignee, no word search`, r?.kind === "tasks" && r.byAssignee === true && !r.words && r.state === "open" && r.tenderId === FIRE, r);
}
{
  const r = intent(ask("מי מטפל במשימות שבאיחור?", { page: FIRE }));
  ok("'who handles the overdue tasks' → overdue tasks by assignee", r?.kind === "tasks" && r.byAssignee === true && r.state === "overdue" && !r.words, r);
  const g = intent(ask("מי מטפל בערבות?", { page: FIRE }));
  ok("'who handles the guarantee' still searches the word", g?.kind === "tasks" && !g.byAssignee && (g.words ?? []).includes("בערבות"), g);
  const d = intent(ask("מי מטפל במשימות הפתוחות בכל המכרזים?", { page: FIRE }));
  ok("'who handles the open tasks in all tenders' → across, by assignee", d?.kind === "tasks" && d.byAssignee === true && d.tenderId === null, d);
  const u = intent(ask("יש משימות שלא שויכו?", { page: FIRE }));
  ok("'unassigned tasks' unchanged", u?.kind === "tasks" && u.unassigned === true && !u.byAssignee, u);
}

// Production acceptance, round 2 (13.12): this month, rest of month, a date, past submissions
{
  const AYA = "77777777-7777-4777-8777-777777777777";
  const T = [...tenders, { id: AYA, name: "איכילוב 265514 שירותי ניקיון", status: "reviewing" as const, tender_number: "265514" }, { id: "88888888-8888-4888-8888-888888888888", name: "מכרז 2026/12 ציוד", status: "preparing" as const, tender_number: "12/2026" }];
  const at = (question: string, page: string | null = FIRE) => intent(routeQuestion({ question, tenders: T, members, pageTenderId: page, followUp: null, aiEnabled: false }));
  for (const [q, date] of [["איזה מכרז צריך להגיש ב-03.12.26?", "2026-12-03"], ["איזה מכרז צריך להגיש ב-03/12/2026?", "2026-12-03"], ["מה מגישים ב-3.12.2026", "2026-12-03"], ["אילו מכרזים מגישים ב 3/12?", "0000-12-03"], ["מה צריך להגיש ב-15.1.27?", "2027-01-15"]] as const) {
    const r = at(q);
    ok(`'${q}' → submissions on ${date}, all tenders`, r?.kind === "deadlines" && r.tenderId === null && r.submissionOnly && r.period?.date === date, r);
  }
  for (const [q, month] of [["איזה מכרזים צריך להגיש החודש?", "whole"], ["מה מגישים בחודש הזה?", "whole"], ["מה צריך להגיש עד סוף החודש?", "rest"], ["אילו הגשות יש עד סוף החודש?", "rest"], ["מה הגשנו בחודש שעבר?", "last"]] as const) {
    const r = at(q);
    ok(`'${q}' → month "${month}", all tenders`, r?.kind === "deadlines" && r.tenderId === null && r.period?.month === month, r);
  }
  for (const q of ["אילו מועדי הגשה עברו?", "באילו מכרזים מועד ההגשה כבר עבר?", "אילו מכרזים פעילים שמועד ההגשה שלהם חלף?"]) {
    const r = at(q);
    ok(`'${q}' → past submission dates, all tenders`, r?.kind === "deadlines" && r.tenderId === null && r.submissionOnly && r.period?.past === true, r);
  }
  const n = at("מה תנאי הסף של מכרז 12/2026?");
  ok("a tender number like 12/2026 is not read as a date", n?.kind === "content" && n.tenderId === "88888888-8888-4888-8888-888888888888", n);
  const k = at("מה תנאי הסף של מכרז 265514?");
  ok("tender number 265514 still found", k?.kind === "content" && k.tenderId === AYA, k);
  const w = at("מתי צריך להגיש?");
  ok("'when do we submit' on a page → still that tender", w?.kind === "submission" && w.tenderId === FIRE, w);
  const x = at("מתי צריך להגיש את המכרז הזה?");
  ok("'this tender' with submission → that tender", x?.kind === "submission" && x.tenderId === FIRE, x);
  const y = at("אילו מועדים יש החודש במכרז הזה?");
  ok("dates this month in this tender → that tender", y?.kind === "deadlines" && y.tenderId === FIRE, y);
  const z = at("אילו משימות באיחור?");
  ok("'overdue tasks' unchanged (not past submissions)", z?.kind === "tasks" && z.state === "overdue", z);
}

console.log(`Intent (no AI): ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
