import { getTenderAnalysis } from "@/lib/assistant/data";
import { handleToolRequest } from "@/lib/assistant/tool-route";

// Read-only tool for n8n ("Get Tender Analysis"): the stored analysis of one tender, with
// aliases instead of names and a signed source id for each source reference (ADR-39)
export async function POST(request: Request) {
  return handleToolRequest(request, "tender-analysis", ({ db, dir, map, srcKey, body }) =>
    getTenderAnalysis(db, dir, map, srcKey, { tender_name: body.tender_name }),
  );
}
