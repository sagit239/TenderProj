import fs from "node:fs";
import path from "node:path";

// Reads the random secrets that dev-with-mocks.mjs wrote for the current run. They live in the
// git-ignored .local folder, change on every run, and are never real secrets.
export function localSecrets(): { tokenSecret: string; webhookSecret: string } {
  const file = path.join(process.cwd(), "tests/assistant/.local/secrets.json");
  if (!fs.existsSync(file)) throw new Error("Start the app with tests/assistant/dev-with-mocks.mjs first");
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
