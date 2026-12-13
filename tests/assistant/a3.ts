import { PrivacyMap, REMOVED, normalizeName } from "@/lib/assistant/privacy";
let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, info?: unknown) => { cond ? pass++ : fail++; if (!cond) console.log("FAIL", name, info ?? ""); };
const members = [
  { id: "m1", name: "דנה כהן" }, { id: "m2", name: "רון לוי" }, { id: "m3", name: "משה כהן" },
  { id: "m4", name: "Sarah Levi" }, { id: "m5", name: "דנה אברהם" },
];
const tenders = [
  { id: "t1", name: "מכרז מרכז רפואי 12345678 - ציוד הדגמה" }, { id: "t2", name: "מכרז אלפא" }, { id: "t3", name: "בטא" },
];
const map = new PrivacyMap("key-1", members, tenders, ["Acme Ltd", "גזית"]);
const map2 = new PrivacyMap("key-2", members, tenders, []);
const s = (t: string) => map.scrub(t);
const has = (out: string, ...words: string[]) => words.some((w) => out.includes(w));
const A = (id: string) => map.memberName(id)!;
const TA = (id: string) => map.tenderName(id)!;
ok("alias format", /^אחראי [A-Z0-9]{3}$/.test(A("m1")) && /^מכרז [A-Z0-9]{3}$/.test(TA("t1")));
ok("aliases stable", A("m1") === new PrivacyMap("key-1", members, tenders).memberName("m1"));
ok("aliases differ per conversation", A("m1") !== map2.memberName("m1") || TA("t1") !== map2.tenderName("t1"));
ok("aliases unique", new Set(members.map((m) => A(m.id))).size === members.length);
const cases: [string, string[], string[]][] = [
  ["מה המשימות של דנה כהן?", [A("m1")], ["דנה", "כהן"]],
  ["מה המשימות של רון?", [A("m2")], ["רון"]],
  ["מה המשימות של לרון?", [A("m2")], ["רון"]],
  ["ומשה כהן אחראי?", ["ו" + A("m3")], ["משה"]],
  ["מה עם לוי", [A("m2")], ["לוי"]],
  ["משימה אחרונה", ["אחרונה"], ["אחראי"]],
  ["Ask Sarah Levi now", [A("m4")], ["Sarah"]],
  ["sarah levi", [A("m4")], ["sarah"]],
  ["אברהם יעזור", [A("m5")], ["אברהם"]],
  ["מה מועד ההגשה במכרז מרכז רפואי 12345678 - ציוד הדגמה?", [TA("t1")], ["מרכז רפואי", "12345678"]],
  ["ומה במכרז אלפא", [TA("t2")], ["אלפא"]],
  ["מה הסטטוס של אלפא", [TA("t2")], ["אלפא"]],
  ["כתבו ל-dana@corp.co.il או 054-1234567", [REMOVED], ["dana", "054", "corp"]],
  ["טלפון 03-6123456 ו-+972 52 123 4567 ו 0521234567", [REMOVED], ["6123456", "123 4567", "0521234567"]],
  ["ראו https://example.com/a?b=1 ו-www.site.co.il", [REMOVED], ["example.com", "site.co.il"]],
  ["ת.ז. 123456782", [REMOVED], ["123456782"]],
  ["כרטיס 4111 1111 1111 1111", [REMOVED], ["4111"]],
  ["Acme ltd וגם גזית בע\"מ", [REMOVED], ["Acme", "גזית"]],
];
for (const [input, must, mustNot] of cases) { const out = s(input); ok(`case: ${input}`, must.every((m) => out.includes(m)) && !has(out, ...mustNot), out); }
// "דנה" is shared by two members, so it alone must stay
ok("shared first name not replaced", s("דנה אמרה") === "דנה אמרה");
ok("tender number kept outside name", s("מכרז מספר 12345678") === "מכרז מספר 12345678");
ok("9 digits not an ID kept", s("סכום 123456789") === "סכום 123456789");
ok("date kept", s("עד 2026-12-30 בשעה 12:00") === "עד 2026-12-30 בשעה 12:00");
ok("amount kept", s("ערבות 50,000 ש\"ח") === "ערבות 50,000 ש\"ח");
const orig = "דנה כהן ומשה כהן אחראים על מכרז אלפא";
const back = map.restore(s(orig));
ok("restore roundtrip", back === orig, back);
ok("restore leaves other text", map.restore("אין שמות כאן") === "אין שמות כאן");
ok("tenderIdForAlias full", map.tenderIdForAlias(TA("t1")) === "t1");
ok("tenderIdForAlias code", map.tenderIdForAlias(TA("t2").split(" ")[1]) === "t2");
ok("tenderIdForAlias none", map.tenderIdForAlias("מרכז רפואי") === null);
ok("normalize", normalizeName("\u200Fמכרז   אלפא ") === "אלפא");
const empty = new PrivacyMap("k", [], [], []);
ok("empty map", empty.scrub("שלום רון") === "שלום רון" && empty.restore("x") === "x");
// ADR-49: a member whose name has an everyday word ("מכרז") does not turn that word into an alias
{
  const m = new PrivacyMap("k", [{ id: "x1", name: "רונית מכרז" }], [], []);
  const s = m.scrub("איזה מכרז הכי מסוכן? ומה רונית עושה? ורונית מכרז?");
  ok("everyday word in a name is kept", s.startsWith("איזה מכרז הכי"), s);
  ok("the first name alone still becomes an alias", !/(^|\s)ו?רונית(\s|\?)/.test(s), s);
  ok("the full name still becomes an alias", !s.includes("רונית מכרז"), s);
}
console.log(`A3: ${pass} passed, ${fail} failed`);
