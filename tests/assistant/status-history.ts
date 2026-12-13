// Status history read path (ADR-46), offline: requestStatusHistory against a local fake n8n.
// Checks: off when not set up, only the tender id and the secret are sent, the answer is cleaned
// and sorted newest first, and every failure becomes "failed" without throwing.
import http from "node:http";
import type { AddressInfo } from "node:net";

const SECRET = "test-secret-0123456789abcdef";
const TENDER = "32d5ec05-94a0-4fea-b259-52541feb528a";

let pass = 0;
let fail = 0;
const check = (name: string, good: boolean, info?: unknown) => {
  if (good) pass++;
  else fail++;
  console.log(good ? "PASS" : "FAIL", name, good ? "" : JSON.stringify(info));
};

type Reply = { code: number; body: unknown; raw?: string };
let reply: Reply = { code: 200, body: {} };
const seen: { secret: unknown; body: unknown }[] = [];

const server = http.createServer((req, res) => {
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    seen.push({ secret: req.headers["x-webhook-secret"], body: JSON.parse(data || "null") });
    res.writeHead(reply.code, { "content-type": "application/json" });
    res.end(reply.raw ?? JSON.stringify(reply.body));
  });
});

(async () => {
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as AddressInfo).port;
  const n8n = await import("@/lib/n8n");

  // Not set up (automation 1 logging is, the read path is not): hidden button, nothing sent
  delete process.env.N8N_STATUS_HISTORY_WEBHOOK_URL;
  process.env.N8N_STATUS_WEBHOOK_URL = "https://example.com/logging";
  delete process.env.N8N_EXPORT_WEBHOOK_URL;
  process.env.N8N_WEBHOOK_SECRET = SECRET;
  check("off: button hidden", n8n.isStatusHistorySetUp() === false);
  const off = await n8n.requestStatusHistory(TENDER);
  check("off: not_configured, nothing sent", !off.ok && off.error === "not_configured" && seen.length === 0, off);

  // Set up but not https
  process.env.N8N_STATUS_HISTORY_WEBHOOK_URL = "http://example.com/x";
  const bad = await n8n.requestStatusHistory(TENDER);
  check("http address refused", !bad.ok && bad.error === "config" && seen.length === 0, bad);

  process.env.N8N_STATUS_HISTORY_WEBHOOK_URL = `http://localhost:${port}/status-history`;
  check("set up: button shown", n8n.isStatusHistorySetUp() === true);

  reply = {
    code: 200,
    body: {
      success: true,
      history: [
        { changed_at: "2026-12-11T14:41:55.000Z", old_status: "לא ניגשים", new_status: "ניגשים – בהכנה", changed_by: "a@x.com", tender_name: "secret name" },
        { changed_at: "2026-12-11T19:44:10.000Z", old_status: "ניגשים – בהכנה", new_status: "הוגש", changed_by: "b@x.com" },
        { changed_at: "not a date", old_status: "x", new_status: "y", changed_by: "c@x.com" },
        "junk",
      ],
    },
  };
  const ok = await n8n.requestStatusHistory(TENDER);
  const sent = seen.at(-1);
  check("secret sent in header", sent?.secret === SECRET, sent?.secret ? "other" : "missing");
  check("only the tender id sent", JSON.stringify(sent?.body) === JSON.stringify({ tender_id: TENDER }), sent?.body);
  check("answer ok", ok.ok, ok);
  if (ok.ok) {
    check("bad rows dropped", ok.history.length === 2, ok.history.length);
    check("newest first", ok.history[0]?.new_status === "הוגש" && ok.history[1]?.new_status === "ניגשים – בהכנה", ok.history);
    check("only four fields", ok.history.every((r) => Object.keys(r).sort().join() === "changed_at,changed_by,new_status,old_status"), ok.history);
  }

  reply = { code: 200, body: [{ success: true, history: [] }] };
  const empty = await n8n.requestStatusHistory(TENDER);
  check("one-item list form, empty history", empty.ok && empty.history.length === 0, empty);

  for (const [name, r] of [
    ["403 (wrong secret)", { code: 403, body: null, raw: "Authorization data is wrong!" }],
    ["500", { code: 500, body: { success: false } }],
    ["success false", { code: 200, body: { success: false, message: "x" } }],
    ["no history list", { code: 200, body: { success: true } }],
    ["not json", { code: 200, body: null, raw: "Workflow was started" }],
  ] as [string, Reply][]) {
    reply = r;
    const res = await n8n.requestStatusHistory(TENDER);
    check(`${name} -> failed`, !res.ok && res.error === "failed", res);
  }

  // Unreachable n8n: no throw
  process.env.N8N_STATUS_HISTORY_WEBHOOK_URL = "http://localhost:1/status-history";
  const down = await n8n.requestStatusHistory(TENDER);
  check("n8n down -> failed", !down.ok && down.error === "failed", down);

  server.close();
  console.log(`status history read: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
