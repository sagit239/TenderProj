// Runs the assistant tests that need no running server: config and flag, tokens, privacy
// (offline), and the read layer and "overdue" rule against the Development database (read only).
// Usage: npm run test:assistant
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const suites = [
  ["a1a2.ts", false],
  ["a3.ts", false],
  ["a7-flag.ts", false],
  ["preview-guard.ts", false],
  ["demo-filter.ts", false],
  ["intent.ts", false],
  ["intent-no-ai.ts", false],
  ["status-history.ts", false],
  ["a4.ts", true],
  ["a6-overdue.ts", true],
];

let failed = 0;
for (const [file, needsDb] of suites) {
  const args = ["--conditions=react-server", "--import", "tsx", ...(needsDb ? ["--env-file=.env"] : []), path.join(here, file)];
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8" });
  const out = `${r.stdout}${r.stderr}`;
  const summary = out.match(/^.*\d+ passed, (\d+) failed.*$/m);
  const ok = r.status === 0 && summary && summary[1] === "0";
  if (!ok) {
    failed++;
    console.log(out.split("\n").filter((l) => /FAIL|Error/.test(l)).join("\n"));
  }
  console.log(`${ok ? "OK  " : "FAIL"} ${file}: ${summary ? summary[0] : "no summary"}`);
}
process.exit(failed ? 1 : 0);
