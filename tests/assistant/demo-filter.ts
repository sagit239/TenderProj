// The demo filter: the tools see only approved tender ids whose name also has the demo prefix;
// aliases of real tenders and partial names that match real tenders find nothing. Offline, fake data.
import { demoOnly, privacyMapFor, resolveTender, getOperationalData } from "@/lib/assistant/data";
let pass = 0, fail = 0;
const ok = (n: string, c: boolean) => { c ? pass++ : fail++; console.log(c ? "PASS" : "FAIL", n); };
const t = (id: string, name: string) => ({ id, name, status: "preparing" as const, department: "medical" as const, created_at: "2026-01-01" });
const all = {
  members: [{ id: "m1", name: "ישראל ישראלי" }],
  tenders: [t("r1", "מכרז 6323 אמיתי"), t("r2", "מאוחדת כפפות"), t("d1", "דמו - כפפות ניטריל"), t("d2", "מכרז דמו - ציוד מעבדה"), t("d3", "דמו - לא מאושר"), t("r3", "מכרז אמיתי")],
};
const map = privacyMapFor("k".repeat(40), all, []);
const dir = demoOnly(all, { prefix: "דמו -", ids: ["d1", "d2", "r3"] });
ok("only the two approved demo tenders remain", dir.tenders.map((x) => x.id).join() === "d1,d2");
ok("a demo-named tender that is not approved is left out", !dir.tenders.some((x) => x.id === "d3"));
ok("an approved id whose name lacks the prefix is left out", !dir.tenders.some((x) => x.id === "r3"));
ok("'מכרז ' before the prefix still counts as demo", dir.tenders.some((x) => x.id === "d2"));
ok("members are kept (names are aliased anyway)", dir.members.length === 1);
ok("no filter keeps all tenders", demoOnly(all, null).tenders.length === 6);
ok("a real tender's alias is not found", resolveTender(dir, map, map.tenderName("r1")).kind === "none");
ok("a real tender's name is not found", resolveTender(dir, map, "מכרז 6323 אמיתי").kind === "none");
ok("'כפפות' finds only the demo tender", (() => { const r = resolveTender(dir, map, "כפפות"); return r.kind === "found" && r.tender.id === "d1"; })());
ok("a demo tender's alias is found", resolveTender(dir, map, map.tenderName("d2")).kind === "found");
(async () => {
  const calls: string[][] = [];
  const q = { select: () => q, in: (_c: string, ids: string[]) => { calls.push(ids); return q; }, eq: () => q, order: () => q, then: (r: (v: unknown) => void) => r({ data: [], error: null }) };
  const db = { from: () => q } as never;
  const out = await getOperationalData(db, dir, map, { scope: "all" });
  ok("'all' returns only demo tenders", out.tenders.length === 2);
  ok("database reads ask only for demo tender ids", calls.every((ids) => ids.every((id) => id.startsWith("d"))));
  console.log(`Demo filter: ${pass} passed, ${fail} failed`);
})();
