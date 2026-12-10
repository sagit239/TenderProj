import { createClient } from "@/lib/db/server";
import { assistantConfig } from "@/lib/assistant/config";
import { checkConversation, sessionId } from "@/lib/assistant/tokens";
import { resetAssistantMemory } from "@/lib/n8n";

// Ends a conversation: "שיחה חדשה" and sign-out delete its memory in n8n (ADR-39). Without the AI
// path there is no memory in n8n, so nothing is sent (ADR-43).
// An expired token is accepted here, but only the user's own and correctly signed one.
export async function POST(request: Request) {
  const config = assistantConfig();
  if (config.state !== "ready") return new Response(null, { status: 404 });

  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getClaims();
  const uid = auth?.claims?.sub;
  if (!uid) return new Response(null, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const check = checkConversation(config.tokenSecret, body?.conversation, uid);
  if (config.ai && (check.ok || check.reason === "expired")) {
    await resetAssistantMemory(
      { url: config.ai.webhookUrl, secret: config.ai.webhookSecret },
      sessionId(config.tokenSecret, check.conversation),
    );
  }
  return new Response(null, { status: 204 });
}
