"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2, MessageCircle, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useAssistantTender } from "@/components/assistant/AssistantContext";
import {
  endConversation,
  loadConversation,
  saveConversation,
  type AssistantMessage,
} from "@/components/assistant/storage";

// AI assistant: a fixed button on every screen and a side panel (DESIGN "עוזר המכרזים", PRD F16)

const MAX_LENGTH = 1000;
const COUNTER_FROM = 900;

const ERRORS: Record<string, string> = {
  quota: "העוזר הגיע למגבלת השימוש. אפשר לנסות שוב מאוחר יותר.",
  timeout: "העוזר לא ענה בזמן. אפשר לנסות שוב.",
  failed: "העוזר לא זמין כרגע. אפשר לנסות שוב בעוד כמה דקות.",
};

const EXAMPLES_TENDER = ["מה מועד ההגשה?", "אילו סעיפים בעייתיים יש במכרז?", "אילו משימות פתוחות נשארו?"];
const EXAMPLES_ALL = ["אילו משימות באיחור?", "אילו מועדים יש בשבוע הקרוב?", "מה הסטטוס של כל המכרזים?"];

// The reply is shown as plain text: bold marks are dropped and list marks become bullets
function plain(text: string) {
  return text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^\s*[*-]\s+/gm, "• ");
}

export function Assistant() {
  const tender = useAssistantTender();
  const [open, setOpen] = useState(false);
  // Read once from this tab's storage. The panel starts closed, so the server render matches.
  const [initial] = useState(() =>
    typeof window === "undefined" ? { conversation: null, messages: [] } : loadConversation(),
  );
  const [messages, setMessages] = useState<AssistantMessage[]>(initial.messages);
  const [conversation, setConversation] = useState<string | null>(initial.conversation);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; question: string } | null>(null);
  const [expiredNotice, setExpiredNotice] = useState(false);
  // The tender whose context was switched off; another tender page brings the context back
  const [unscopedId, setUnscopedId] = useState<string | null>(null);
  const scoped = tender !== null && unscopedId !== tender.id;
  const [confirmNew, setConfirmNew] = useState(false);
  const [mobile, setMobile] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    saveConversation({ conversation, messages });
  }, [conversation, messages]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // On a phone the panel covers the screen, so the page behind does not scroll
  useEffect(() => {
    if (!open || !mobile) return;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, [open, mobile]);

  useEffect(() => {
    if (open) endRef.current?.scrollIntoView({ block: "end" });
  }, [open, messages, busy, error]);

  // The input grows up to five lines
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const max = 5 * 22 + 18;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, max)}px`;
    el.style.overflowY = el.scrollHeight + 2 > max ? "auto" : "hidden";
  }, [input, open]);

  const openPanel = () => {
    setOpen(true);
    setTimeout(() => inputRef.current?.focus(), 0);
  };
  const closePanel = useCallback(() => {
    setOpen(false);
    setTimeout(() => launcherRef.current?.focus(), 0);
  }, []);

  const contextTender = tender && scoped ? tender : null;

  async function send(text: string) {
    const question = text.trim();
    if (!question || question.length > MAX_LENGTH || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setExpiredNotice(false);
    setInput("");
    setMessages((m) => [...m, { role: "user", text: question }]);
    try {
      const res = await fetch("/api/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversation, message: question, tender_id: contextTender?.id ?? null }),
      });
      const data = (await res.json().catch(() => null)) as {
        conversation?: string;
        expired?: boolean;
        reply?: string;
        sources?: { label: string; href: string }[];
        error?: string;
      } | null;
      if (data?.conversation) setConversation(data.conversation);
      if (data?.expired) {
        // The old conversation ended: only the new question stays on screen
        setMessages([{ role: "user", text: question }]);
        setExpiredNotice(true);
      }
      if (res.ok && data?.reply) {
        const reply = data.reply;
        setMessages((m) => [...m, { role: "assistant", text: plain(reply), sources: data.sources ?? [] }]);
      } else {
        throw new Error(data?.error && ERRORS[data.error] ? data.error : "failed");
      }
    } catch (err) {
      const code = err instanceof Error && ERRORS[err.message] ? err.message : "failed";
      // The question goes back to the input, and leaves the list
      setMessages((m) => (m.at(-1)?.role === "user" && m.at(-1)?.text === question ? m.slice(0, -1) : m));
      setInput(question);
      setError({ code, question });
    } finally {
      busyRef.current = false;
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }

  async function startNew() {
    setConfirmNew(false);
    const old = conversation;
    setMessages([]);
    setConversation(null);
    setError(null);
    setExpiredNotice(false);
    setInput("");
    await endConversation(old);
    inputRef.current?.focus();
  }

  // Esc closes the panel wherever the focus is (also after a source link moved it to the page),
  // unless a dialog of its own or of the page is open: then Esc closes that dialog first
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      closePanel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, closePanel]);

  // On a phone, Tab stays inside the panel
  function onPanelKeyDown(e: React.KeyboardEvent) {
    if (e.key !== "Tab" || !mobile || !panelRef.current) return;
    const items = [...panelRef.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), textarea:not([disabled])")];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const tooLong = input.trim().length > MAX_LENGTH;
  const examples = tender ? EXAMPLES_TENDER : EXAMPLES_ALL;

  return (
    <>
      {!open && (
        <button
          ref={launcherRef}
          type="button"
          onClick={openPanel}
          aria-label="עוזר המכרזים"
          title="עוזר המכרזים"
          className="fixed bottom-4 left-4 z-40 inline-flex size-14 items-center justify-center rounded-full bg-accent text-white shadow-dialog transition-colors hover:bg-accent-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text md:bottom-6 md:left-6"
        >
          <MessageCircle size={26} strokeWidth={1.75} />
        </button>
      )}

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-modal={mobile}
          aria-labelledby="assistant-title"
          onKeyDown={onPanelKeyDown}
          className="fixed inset-0 z-50 flex flex-col bg-white text-text motion-safe:animate-fade-in md:inset-auto md:top-12 md:bottom-0 md:left-0 md:z-40 md:w-[400px] md:border-r md:border-line md:shadow-dialog"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line ps-4 pe-2 py-2">
            <h2 id="assistant-title" className="text-h2">
              עוזר המכרזים
            </h2>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => (messages.length ? setConfirmNew(true) : startNew())}
                disabled={busy}
              >
                שיחה חדשה
              </Button>
              <button
                type="button"
                onClick={closePanel}
                aria-label="סגירת העוזר"
                className="inline-flex size-11 items-center justify-center rounded-control text-muted hover:bg-surface hover:text-text focus-visible:outline-2 focus-visible:outline-text md:size-9"
              >
                <X size={20} strokeWidth={1.75} />
              </button>
            </div>
          </div>

          {tender && (
            <div className="border-b border-line px-4 py-2">
              {scoped ? (
                <span className="inline-flex max-w-full items-center gap-1 rounded-tag bg-surface ps-2 text-small text-charcoal">
                  <span className="truncate">שאלות על: {tender.name}</span>
                  <button
                    type="button"
                    onClick={() => setUnscopedId(tender.id)}
                    aria-label="שאלות על כל המכרזים"
                    title="שאלות על כל המכרזים"
                    className="inline-flex size-11 shrink-0 items-center justify-center rounded-tag text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-text md:size-7"
                  >
                    <X size={14} strokeWidth={2} />
                  </button>
                </span>
              ) : (
                <span className="text-small text-muted">שאלות על כל המכרזים</span>
              )}
            </div>
          )}

          <div className="flex-1 overflow-y-auto px-4 py-3" aria-live="polite">
            {expiredNotice && (
              <p className="mb-3 rounded-control bg-surface px-3 py-2 text-small text-charcoal">
                השיחה הקודמת הסתיימה. זו שיחה חדשה.
              </p>
            )}
            {messages.length === 0 && !busy && !error && (
              <div className="pt-2">
                <p className="mb-3 text-body text-muted">אפשר לשאול על תוכן המכרזים ועל מצב העבודה.</p>
                <div className="flex flex-col items-start gap-1">
                  {examples.map((q) => (
                    <Button key={q} variant="ghost" size="sm" onClick={() => send(q)}>
                      {q}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <ul className="flex flex-col gap-3">
              {messages.map((m, i) =>
                m.role === "user" ? (
                  <li key={i} className="max-w-[85%] self-start rounded-card bg-surface px-3 py-2 text-body whitespace-pre-wrap">
                    {m.text}
                  </li>
                ) : (
                  <li
                    key={i}
                    className="max-w-[92%] self-end rounded-card border border-line bg-white px-3 py-2 text-body whitespace-pre-wrap"
                  >
                    {m.text}
                    {m.sources.length > 0 && (
                      <p className="mt-2 text-small text-muted">
                        מקור:{" "}
                        {m.sources.map((s, j) => (
                          <span key={s.href}>
                            {j > 0 && " / "}
                            <Link
                              href={s.href}
                              onClick={() => mobile && closePanel()}
                              className="underline hover:text-text focus-visible:outline-2 focus-visible:outline-text"
                            >
                              {/* Isolated like the sources in the tabs, so Latin file names keep their order */}
                              <bdi>{s.label}</bdi>
                            </Link>
                          </span>
                        ))}
                      </p>
                    )}
                  </li>
                ),
              )}
              {busy && (
                <li className="inline-flex items-center gap-2 self-end rounded-card border border-line px-3 py-2 text-body text-muted">
                  <Loader2 size={16} className="motion-safe:animate-spin" aria-hidden />
                  העוזר חושב…
                </li>
              )}
            </ul>
            {error && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control bg-accent-tint px-3 py-2 text-small text-accent">
                <span>{ERRORS[error.code]}</span>
                <Button variant="secondary" size="sm" onClick={() => send(error.question)} disabled={busy}>
                  ניסיון חוזר
                </Button>
              </div>
            )}
            <div ref={endRef} />
          </div>

          <form
            className="border-t border-line px-4 pt-3 pb-4"
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
          >
            <label htmlFor="assistant-input" className="mb-1 block text-small font-semibold">
              שאלה לעוזר
            </label>
            <div className="flex items-end gap-2">
              <textarea
                id="assistant-input"
                ref={inputRef}
                value={input}
                rows={1}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                disabled={busy}
                aria-describedby="assistant-note"
                className="min-h-11 flex-1 resize-none rounded-control border border-input-border px-3 py-2 text-body focus-visible:outline-2 focus-visible:outline-text disabled:bg-surface md:min-h-[38px]"
              />
              <Button type="submit" variant="accent" disabled={busy || !input.trim() || tooLong}>
                שליחה
              </Button>
            </div>
            {input.trim().length > COUNTER_FROM && (
              <p className={`mt-1 text-small ${tooLong ? "text-accent" : "text-muted"}`}>
                {input.trim().length}/{MAX_LENGTH}
              </p>
            )}
            <p id="assistant-note" className="mt-2 text-small text-muted">
              השאלה נשלחת לשירות AI חיצוני. אין לכתוב בה שם חברה, שמות לקוחות או מידע פנימי.
            </p>
          </form>

          <Dialog
            open={confirmNew}
            onClose={() => setConfirmNew(false)}
            title="להתחיל שיחה חדשה?"
            footer={
              <>
                <Button variant="accent" onClick={startNew}>
                  שיחה חדשה
                </Button>
                <Button variant="secondary" onClick={() => setConfirmNew(false)}>
                  ביטול
                </Button>
              </>
            }
          >
            <p className="text-body">השיחה הנוכחית תימחק, והעוזר לא יזכור אותה.</p>
          </Dialog>
        </div>
      )}
    </>
  );
}
