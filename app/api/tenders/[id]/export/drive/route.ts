import { NextResponse } from "next/server";
import { createClient } from "@/lib/db/server";
import { loadDriveExportPayload } from "@/lib/drive-export";
import { requestDriveExport } from "@/lib/n8n";

// n8n is given up to 60 seconds to create the Google Docs document (ADR-38)
export const maxDuration = 90;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

// Sends the tender summary to the n8n automation that saves it to Google Drive (PRD F11)
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return fail("not_found", 404);

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  if (!auth?.claims) return fail("unauthorized", 401);

  // Read with the user's own client: the database access rules decide whether this tender is theirs
  let payload;
  try {
    payload = await loadDriveExportPayload(supabase, id);
  } catch {
    console.error(`[n8n] drive export: could not load tender ${id}`);
    return fail("failed", 500);
  }
  if (!payload) return fail("not_found", 404);

  const result = await requestDriveExport(payload);
  if (result.ok) {
    return NextResponse.json(
      { document_url: result.document_url, folder_url: result.folder_url },
      { headers: { "Cache-Control": "no-store" } },
    );
  }
  const status = { not_configured: 404, config: 500, timeout: 504, failed: 502 }[result.error];
  return fail(result.error, status);
}
