import { getOperationalData } from "@/lib/assistant/data";
import { handleToolRequest } from "@/lib/assistant/tool-route";

// Read-only tool for n8n ("Get Operational Data"): tenders and tasks in the shape of the existing
// sub-workflow, whose tested code keeps computing overdue, open and completed tasks (ADR-39)
export async function POST(request: Request) {
  return handleToolRequest(request, "operational", ({ db, dir, map, body }) =>
    getOperationalData(db, dir, map, { tender_name: body.tender_name, scope: body.scope }),
  );
}
