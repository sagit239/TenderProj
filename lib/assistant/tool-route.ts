import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/db/admin";
import { assistantConfig } from "@/lib/assistant/config";
import { demoOnly, loadDirectory, privacyMapFor } from "@/lib/assistant/data";
import type { PrivacyMap } from "@/lib/assistant/privacy";
import { aliasKey, checkToolToken, sourceKey } from "@/lib/assistant/tokens";

// Shared checks of the two read-only tool routes that n8n calls (ADR-39), in this order:
// assistant and its AI path on (else 404), the shared n8n secret, a valid tool token, a JSON object body.
// Errors are generic on purpose; the log keeps only the tool name, a code and the duration.

type Directory = Awaited<ReturnType<typeof loadDirectory>>;
export type ToolContext = {
  db: SupabaseClient;
  dir: Directory;
  map: PrivacyMap;
  srcKey: string;
  body: Record<string, unknown>;
};

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// Compares hashes, so both sides have the same length
function sameSecret(given: string | null, expected: string) {
  const a = createHash("sha256").update(given ?? "").digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b) && given !== null;
}

export async function handleToolRequest(
  request: Request,
  tool: string,
  run: (ctx: ToolContext) => Promise<unknown>,
): Promise<Response> {
  const started = Date.now();
  const config = assistantConfig();
  // The tools exist only for n8n, so without the AI path they do not exist at all (ADR-43)
  if (config.state !== "ready" || !config.ai) return json({ error: "not_found" }, 404);

  const log = (code: string) => console.log(`[assistant] tool ${tool}: ${code} in ${Date.now() - started}ms`);
  if (!sameSecret(request.headers.get("x-webhook-secret"), config.ai.webhookSecret)) {
    log("401 secret");
    return json({ error: "unauthorized" }, 401);
  }
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const sid = checkToolToken(config.tokenSecret, bearer);
  if (!sid) {
    log("401 token");
    return json({ error: "unauthorized" }, 401);
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    log("400 body");
    return json({ error: "bad_request" }, 400);
  }

  try {
    const db = createAdminClient();
    const all = await loadDirectory(db);
    // The privacy layer knows every name, so real names are still replaced by aliases. The tools
    // only see the demo tenders when the demo filter is on (dummy-data tests).
    const map = privacyMapFor(aliasKey(config.tokenSecret, sid), all, config.blockedTerms);
    const dir = demoOnly(all, config.demoFilter);
    const result = await run({ db, dir, map, srcKey: sourceKey(config.tokenSecret, sid), body: body as Record<string, unknown> });
    log("200");
    return json(result);
  } catch {
    log("500");
    return json({ error: "failed" }, 500);
  }
}
