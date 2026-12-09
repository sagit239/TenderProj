// Mock of n8n automations 1 and 2 (status history, Drive export). Mode for /export is read from .local/automations-mode.txt on each request:
// ok | fail | slow | notsuccess | badlink | notjson
import http from "node:http";
import fs from "node:fs";
const dir = new URL("./.local/", import.meta.url);
fs.mkdirSync(dir, { recursive: true });
const log = new URL("automations-requests.jsonl", dir);
let n = 0;
http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const mode = fs.existsSync(new URL("automations-mode.txt", dir)) ? fs.readFileSync(new URL("automations-mode.txt", dir), "utf8").trim() : "ok";
    fs.appendFileSync(log, JSON.stringify({ at: new Date().toISOString(), url: req.url, mode,
      secretOk: req.headers["x-webhook-secret"] === process.env.MOCK_SECRET, type: req.headers["content-type"], body: JSON.parse(body || "null") }) + "\n");
    const json = (code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.url !== "/export") return json(200, { ok: true });
    n++;
    if (mode === "forbidden") { res.writeHead(403); return res.end("Authorization data is wrong!"); }
    if (mode === "fail") return json(500, { success: false, message: "boom" });
    if (mode === "notjson") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("Workflow was started"); }
    if (mode === "notsuccess") return json(200, { success: false, message: "Drive quota" });
    const ok = { success: true, message: "Document created", document_id: `doc${n}`,
      document_url: `https://docs.google.com/document/d/doc${n}/edit`, folder_url: "https://drive.google.com/drive/folders/folder1" };
    if (mode === "badlink") return json(200, { ...ok, document_url: "https://evil.example.com/x" });
    setTimeout(() => json(200, ok), mode === "slow" ? 65000 : 1500);
  });
}).listen(4101, () => console.log("mock2 ready"));
