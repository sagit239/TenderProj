// Routing of questions in the hybrid assistant (ADR-42): which questions the app answers itself,
// which go to the AI, and when the user is asked to clarify. Offline, invented names.
import { routeQuestion, readFollowUp, followUpOf, type FollowUp, type Route } from "@/lib/assistant/intent";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean, got?: unknown) => {
  c ? pass++ : fail++;
  console.log(c ? "PASS" : "FAIL", n, c ? "" : JSON.stringify(got));
};
const GLOVES = "11111111-1111-4111-8111-111111111111";
const PPE = "22222222-2222-4222-8222-222222222222";
const LAB27 = "33333333-3333-4333-8333-333333333333";
const LAB28 = "44444444-4444-4444-8444-444444444444";
const REAL = "55555555-5555-4555-8555-555555555555";
const DANA = "66666666-6666-4666-8666-666666666666";
const YOSI = "77777777-7777-4777-8777-777777777777";
const tenders = [
  { id: GLOVES, name: "דמו - אספקת כפפות ניטריל לבית חולים", status: "preparing" as const },
  { id: PPE, name: "דמו - ציוד מגן אישי למפעל", status: "reviewing" as const },
  { id: LAB27, name: "דמו - מכשור מעבדה 2027", status: "not_bidding" as const },
  { id: LAB28, name: "דמו - מכשור מעבדה 2028", status: "preparing" as const },
];
const members = [
  { id: DANA, name: "דמו - דנה כהן" },
  { id: YOSI, name: "יוסי לוי" },
];
const ask = (question: string, opts: { page?: string | null; follow?: FollowUp | null } = {}): Route =>
  routeQuestion({ question, tenders, members, pageTenderId: opts.page ?? null, followUp: opts.follow ?? null });
const direct = (r: Route) => (r.kind === "direct" ? r.intent : null);

// ---- Operational questions: answered by the app, no AI ----
{
  const r = direct(ask("אילו משימות באיחור?"));
  ok("overdue tasks, all tenders → direct", r?.kind === "tasks" && r.state === "overdue" && r.tenderId === null && r.memberId === null, r);
}
{
  const r = direct(ask("אילו משימות משויכות לדמו דנה?"));
  ok("tasks assigned to 'דמו דנה' → Dana", r?.kind === "tasks" && r.memberId === DANA && r.state === "all", r);
}
{
  const r = direct(ask("מה דנה צריכה לעשות? אילו משימות פתוחות יש לה"));
  ok("open tasks of Dana (natural phrasing)", r?.kind === "tasks" && r.memberId === DANA && r.state === "open", r);
}
{
  const r = direct(ask("כמה משימות הושלמו?"));
  ok("how many tasks were done → direct, done", r?.kind === "tasks" && r.state === "done", r);
}
{
  const r = direct(ask("אילו משימות עוד לא בוצעו במכרז הכפפות?"));
  ok("not yet done in the gloves tender → open, gloves", r?.kind === "tasks" && r.state === "open" && r.tenderId === GLOVES, r);
}
{
  const r = direct(ask("מה הסטטוס של מכרז ציוד מגן?"));
  ok("status by partial name → PPE", r?.kind === "status" && r.tenderId === PPE, r);
}
{
  const r = direct(ask("מה מועד ההגשה?", { page: GLOVES }));
  ok("submission date from the tender page", r?.kind === "submission" && r.tenderId === GLOVES, r);
}
{
  const r = direct(ask("מתי מגישים את מכשור מעבדה 2028?"));
  ok("submission date with a year that tells the two lab tenders apart", r?.kind === "submission" && r.tenderId === LAB28, r);
}
{
  const r = direct(ask("מתי ההגשות הקרובות?"));
  ok("submission dates of all tenders → submission deadlines list", r?.kind === "deadlines" && r.submissionOnly && r.tenderId === null, r);
}
{
  const r = direct(ask("אילו מכרזים נמצאים בהכנה?"));
  ok("tenders in preparation → list by status", r?.kind === "tenders" && r.statuses?.join() === "preparing", r);
}
{
  const r = direct(ask("אילו מכרזים לא ניגשים?"));
  ok("'לא ניגשים' is not read as 'ניגשים'", r?.kind === "tenders" && r.statuses?.join() === "not_bidding", r);
}
{
  const r = direct(ask("מה הסטטוס של כל המכרזים?", { page: GLOVES }));
  ok("status of all tenders, even from a tender page", r?.kind === "status" && r.tenderId === null, r);
}
{
  const r = direct(ask("אילו משימות יש לי השבוע?"));
  ok("tasks this week → open, 7 days", r?.kind === "tasks" && r.period?.days === 7 && r.state === "open", r);
}
{
  const r = direct(ask("אילו מועדים יש בשבוע הקרוב?"));
  ok("deadlines next week → deadlines, 7 days", r?.kind === "deadlines" && r.period?.days === 7 && !r.submissionOnly, r);
}
{
  const r = direct(ask("אילו משימות באיחור, כולל בארכיון?"));
  ok("including the archive → all statuses", r?.kind === "tasks" && r.allStatuses, r);
}
{
  const r = direct(ask("אילו משימות פתוחות יש במכרז הזה?", { page: PPE }));
  ok("'this tender' → the page tender", r?.kind === "tasks" && r.tenderId === PPE && r.state === "open", r);
}

// ---- Questions for the AI, with the tender settled before the call ----
{
  const r = ask("מהם הסיכונים המרכזיים במכרז?", { page: GLOVES });
  ok("risks from the tender page → AI with that tender's data", r.kind === "ai" && r.tenderIds?.join() === GLOVES, r);
}
{
  const r = ask("אילו שאלות הבהרה כדאי לשלוח במכרז הכפפות?");
  ok("clarification questions by partial name → AI with gloves data", r.kind === "ai" && r.tenderIds?.join() === GLOVES, r);
}
{
  const r = ask("סכם לי את הדרישות המרכזיות במכרז ציוד מגן");
  ok("summary of requirements → AI with PPE data", r.kind === "ai" && r.tenderIds?.join() === PPE, r);
}
{
  const r = ask("האם יש סתירות בדרישות בין המכרזים?");
  ok("contradictions across tenders → AI with the active tenders' data", r.kind === "ai" && r.tenderIds?.length === 3 && !r.tenderIds.includes(LAB27), r);
}
{
  const r = ask("מה כדאי לבדוק לפני ההגשה במכרז הכפפות, ואילו משימות פתוחות?");
  ok("combined question (judgment + tasks) → AI with the data", r.kind === "ai" && r.tenderIds?.join() === GLOVES, r);
}
{
  const r = ask("שלום, מה אתה יודע לעשות?");
  ok("unknown intent → AI (tools)", r.kind === "ai" && r.tenderIds === null, r);
}

// ---- Clarifications: no AI call ----
{
  const r = ask("מה תנאי התשלום במכרז מכשור מעבדה?");
  ok("ambiguous name → asks which tender, lists both", r.kind === "clarify" && r.reply.includes("2027") && r.reply.includes("2028"), r);
}
{
  const r = ask("מה מועד ההגשה במכרז 6323?");
  ok("tender that is not available → 'not found' by name", r.kind === "clarify" && r.reply.includes("6323"), r);
}
{
  const r = ask("אילו משימות משויכות למשה?");
  ok("unknown team member → 'no team member named'", r.kind === "clarify" && r.reply.includes("משה"), r);
}
{
  const r = ask("מה הסטטוס?", { page: REAL });
  ok("asked from the page of a tender the assistant may not read → not found", r.kind === "clarify", r);
}
{
  const r = ask("מה הסיכונים?", { page: REAL });
  ok("AI question from such a page → not found, nothing sent", r.kind === "clarify", r);
}

// ---- "המשימות של X" with a name that does not exist (found on the Preview) ----
{
  const r = ask("אילו משימות של זבולון?");
  ok("tasks of an unknown person → clarification, not all tasks", r.kind === "clarify" && /זבולון/.test((r as { reply: string }).reply), r);
  const r2 = direct(ask("מה המשימות של דנה?"));
  ok("tasks of a known person by first name", r2?.kind === "tasks" && r2.memberId === DANA, r2);
  const r3 = direct(ask("מה המשימות של השבוע?"));
  ok("\"של השבוע\" is a period, not a name", r3?.kind === "tasks" && r3.memberId === null, r3);
  const r4 = direct(ask("אילו משימות של מכרז הכפפות פתוחות?"));
  ok("\"של מכרז ...\" is a tender, not a name", r4?.kind === "tasks" && r4.tenderId === GLOVES, r4);
}

// ---- AI on: a date of a kind stays direct; asking what to write in it goes to the AI ----
for (const q of ["מתי צריך להגיש שאלות הבהרה?", "מתי מועד שאלות ההבהרה במכרז הכפפות?", "עד מתי אפשר לשאול שאלות הבהרה?", "מתי כנס המציעים?"]) {
  const r = direct(ask(q, { page: GLOVES }));
  ok(`AI on, a date → direct: ${q}`, r?.kind === "deadlines" && Boolean(r.dtype), ask(q, { page: GLOVES }));
}
for (const q of ["אילו משימות חשובות פתוחות?", "מי מטפל בערבות?"]) {
  const r = direct(ask(q, { page: GLOVES }));
  ok(`AI on, tasks → direct: ${q}`, r?.kind === "tasks", ask(q, { page: GLOVES }));
}
for (const q of ["איזה מכרז הכי מסוכן עבורנו מבחינה משפטית, ומה המשימות הפתוחות בו?", "אילו שאלות הבהרה כדאי לשלוח?", "סכם את הדרישות של המכרז", "מה תנאי הסף במכרז?"]) {
  ok(`AI on, content → AI: ${q}`, ask(q, { page: GLOVES }).kind === "ai", ask(q, { page: GLOVES }));
}
{
  const r = ask("אילו סעיפים בעייתיים יש במכרז, ואילו שאלות הבהרה כדאי לשלוח?", { page: GLOVES });
  ok("\"במכרז, ואילו שאלות…\" is not a tender name → AI on the tender of the page", r.kind === "ai" && r.tenderIds?.[0] === GLOVES, r);
}

// ---- Requests to change something are refused, without data or AI ----
for (const q of ["סמן בבקשה את המשימה 'הגשת ההצעה' במכרז הכפפות כבוצעה.", "תשנה את הסטטוס של מכרז הכפפות להוגש", "בבקשה תוסיף משימה לדנה", "שייך את המשימה לדנה"]) {
  const r = ask(q);
  ok(`action refused: ${q}`, r.kind === "clarify" && /לא לשנות/.test((r as { reply: string }).reply), r);
}
for (const q of ["אילו משימות סגורות?", "מי קבע את מועד ההגשה במכרז הכפפות?", "מה הסטטוס של מכרז הכפפות?", "אילו משימות הושלמו?", "שלושה מכרזים בהכנה?"]) {
  ok(`not an action: ${q}`, ask(q).kind !== "clarify" || !/לא לשנות/.test(JSON.stringify(ask(q))), ask(q));
}

// ---- Follow-up questions ----
{
  const first = direct(ask("אילו משימות משויכות לדנה?"))!;
  const follow = followUpOf(first);
  const r = direct(ask("ומה מהן באיחור?", { follow }));
  ok("follow-up keeps the person and changes the state", r?.kind === "tasks" && r.memberId === DANA && r.state === "overdue", r);
  const r2 = direct(ask("ובמכרז ציוד מגן?", { follow }));
  ok("follow-up with another tender keeps the question", r2?.kind === "tasks" && r2.tenderId === PPE, r2);
}
{
  const first = direct(ask("מה הסטטוס של מכרז הכפפות?"))!;
  const r = direct(ask("ושל מכרז ציוד מגן?", { follow: followUpOf(first) }));
  ok("status follow-up for another tender", r?.kind === "status" && r.tenderId === PPE, r);
}
{
  const r = direct(ask("אילו משימות באיחור?", { follow: { kind: "tasks", tenderId: GLOVES, memberId: DANA, state: "open", allStatuses: false } }));
  ok("a new full question does not inherit the previous filters", r?.kind === "tasks" && r.memberId === null && r.tenderId === null, r);
}
ok("follow-up from the browser: unknown kind is dropped", readFollowUp({ kind: "delete", tenderId: GLOVES }) === null);
ok("follow-up from the browser: bad id becomes null", readFollowUp({ kind: "tasks", tenderId: "x'; drop" })?.tenderId === null);

// ADR-49: "the tender that is submitted first" is picked in code, also from a tender's page
for (const page of [null, tenders[0].id]) {
  for (const q of ["מה מטריד אותך בתנאים של המכרז שמוגש הכי מוקדם?", "מה הדרישות במכרז הקרוב להגשה?", "אילו סעיפים בעייתיים יש במכרז שמועד ההגשה שלו הכי קרוב?"]) {
    const r = routeQuestion({ question: q, tenders, members, pageTenderId: page, followUp: null, aiEnabled: true } as never);
    ok(`nearest (page ${page ? "tender" : "none"}): ${q}`, r.kind === "ai" && (r as { nearest?: boolean }).nearest === true && r.tenderIds === null, r);
  }
}
{
  const r = routeQuestion({ question: "אילו סעיפים בעייתיים יש במכרז?", tenders, members, pageTenderId: tenders[0].id, followUp: null, aiEnabled: true } as never);
  ok("a content question on a tender page stays on that tender", r.kind === "ai" && !(r as { nearest?: boolean }).nearest && r.tenderIds?.[0] === tenders[0].id, r);
}
// ADR-49: one shared word does not pin a question that compares tenders
{
  const named = [...tenders, { id: "w1", name: "חחי - התקשרות לרכישת רכב כיבוי עבור תחנות כוח", status: "reviewing" }] as never[];
  const r = routeQuestion({ question: "איזה מכרז הכי מסוכן עבורנו מבחינה משפטית?", tenders: named, members, pageTenderId: null, followUp: null, aiEnabled: true } as never);
  ok("a comparing question is not pinned by one shared word", r.kind === "ai" && !(r.tenderIds?.length === 1 && r.tenderIds[0] === "w1"), r);
}
console.log(`Intent: ${pass} passed, ${fail} failed`);
