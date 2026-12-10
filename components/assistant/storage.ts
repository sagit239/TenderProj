// The open conversation lives only in this browser tab (sessionStorage): it is gone when the tab
// is closed, and nothing is saved in the database (PRD F16).

export type AssistantMessage =
  | { role: "user"; text: string }
  // mode: "direct" = answered by the app from the data, "ai" = answered by the AI (ADR-42)
  | { role: "assistant"; text: string; sources: { label: string; href: string }[]; mode?: "direct" | "ai" };

// followUp: what the next question may take over from the last direct answer (lib/assistant/intent)
export type StoredConversation = { conversation: string | null; messages: AssistantMessage[]; followUp?: unknown };

const KEY = "tender-assistant";

export function loadConversation(): StoredConversation {
  try {
    const raw = sessionStorage.getItem(KEY);
    const data = raw ? (JSON.parse(raw) as StoredConversation) : null;
    if (data && Array.isArray(data.messages)) return data;
  } catch {
    // Unreadable storage: start empty
  }
  return { conversation: null, messages: [] };
}

export function saveConversation(data: StoredConversation) {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(data));
  } catch {
    // Storage full or blocked: the conversation still works until the page is reloaded
  }
}

// Deletes the conversation here and its memory in n8n ("שיחה חדשה" and sign-out)
export async function endConversation(conversation: string | null) {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Nothing to remove
  }
  if (!conversation) return;
  try {
    await fetch("/api/assistant/reset", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversation }),
      signal: AbortSignal.timeout(3000),
      keepalive: true,
    });
  } catch {
    // The memory expires with the conversation anyway
  }
}
