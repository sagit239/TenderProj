"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Loader2, MessageCircle, Minus, X } from "lucide-react";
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
  quota: "שירות ה-AI הגיע למגבלת השימוש.",
  timeout: "העוזר לא ענה בזמן. אפשר לנסות שוב.",
  failed: "העוזר לא זמין כרגע. אפשר לנסות שוב בעוד כמה דקות.",
};
// Questions about tasks, dates and statuses are answered without the AI, so they keep working
const STILL_WORKS = "שאלות על משימות, מועדים וסטטוסים ממשיכות לעבוד גם עכשיו.";

function errorText(e: { code: string; retryAfter?: number; daily?: boolean }) {
  if (e.code !== "quota") return ERRORS[e.code];
  if (e.daily) return `המכסה היומית של שירות ה-AI נגמרה, והיא מתחדשת בתוך 24 שעות. ${STILL_WORKS}`;
  const wait = e.retryAfter ? `אפשר לנסות שוב בעוד ${e.retryAfter} שניות.` : "אפשר לנסות שוב בעוד דקה.";
  return `${ERRORS.quota} ${wait} ${STILL_WORKS}`;
}

// Panel width on a computer, kept in this browser
const WIDTH_KEY = "tender-assistant-width";
const MIN_WIDTH = 320;
const DEFAULT_WIDTH = 400;
const maxWidth = () => Math.max(MIN_WIDTH, Math.min(760, Math.round(window.innerWidth * 0.6)));
const clampWidth = (w: number) => Math.round(Math.min(Math.max(w, MIN_WIDTH), maxWidth()));
const MAX_RECENT = 2;
// The page moves aside for the panel only when this much room is left for it beside the menu
// (200px); on a narrower screen the panel opens over the page, as before
const MENU_WIDTH = 200;
const MIN_PAGE_WIDTH = 640;

const EXAMPLES_TENDER = ["מה מועד ההגשה?", "אילו סעיפים בעייתיים יש במכרז?", "אילו משימות פתוחות נשארו?"];
// Without the AI path the answers come from the stored data: work status and the saved analysis
const EXAMPLES_TENDER_NO_AI = ["מה תנאי הסף?", "מתי צריך להגיש שאלות הבהרה?", "אילו משימות פתוחות נשארו?"];
const EXAMPLES_ALL = ["אילו משימות באיחור?", "אילו מועדים יש בשבוע הקרוב?", "מה הסטטוס של כל המכרזים?"];

// The reply is shown as plain text: bold marks are dropped and list marks become bullets
function plain(text: string) {
  return text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^\s*[*-]\s+/gm, "• ");
}

// The questions and direct answers since the last AI answer: n8n did not see them, so they go
// along with an AI question as context (ADR-42)
function recentDirect(messages: AssistantMessage[]) {
  const pairs: { q: string; a: string }[] = [];
  for (let i = messages.length - 1; i > 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant") continue;
    if (m.mode !== "direct") break;
    const q = messages[i - 1];
    if (q.role === "user") pairs.unshift({ q: q.text, a: m.text });
    if (pairs.length >= MAX_RECENT) break;
  }
  return pairs;
}

// False on the server and while React hydrates the page, true right after (React re-renders then).
// What the browser keeps in storage must not change that first render, or it would differ from the
// HTML the server sent (React error #418).
const noSubscribe = () => () => {};
function useHydrated() {
  return useSyncExternalStore(noSubscribe, () => true, () => false);
}

// ai: whether questions about tender content go to the AI (ADR-43); without it, operational only
export function Assistant({ ai = false }: { ai?: boolean }) {
  const tender = useAssistantTender();
  const [open, setOpen] = useState(false);
  const hydrated = useHydrated();
  // Read once from this tab's storage; shown on the launcher only after hydration (hasConversation)
  const [initial] = useState(() =>
    typeof window === "undefined" ? { conversation: null, messages: [] } : loadConversation(),
  );
  const [messages, setMessages] = useState<AssistantMessage[]>(initial.messages);
  const [conversation, setConversation] = useState<string | null>(initial.conversation);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ code: string; question: string; retryAfter?: number; daily?: boolean } | null>(null);
  const [followUp, setFollowUp] = useState<unknown>(initial.followUp ?? null);
  // Read once from this browser; used only by the panel, which always starts closed
  const [width, setWidth] = useState(() => {
    if (typeof window === "undefined") return DEFAULT_WIDTH;
    try {
      const saved = Number(localStorage.getItem(WIDTH_KEY));
      return saved ? clampWidth(saved) : DEFAULT_WIDTH;
    } catch {
      return DEFAULT_WIDTH;
    }
  });
  // Seconds since the question was sent, for the progress line
  const [elapsed, setElapsed] = useState(0);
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
    saveConversation({ conversation, messages, followUp });
  }, [conversation, messages, followUp]);

  // On a wide enough computer screen the page moves aside for the open panel (AppShell reads
  // --assistant-width), so the user can keep working beside it
  useEffect(() => {
    const root = document.documentElement;
    const apply = () => {
      const room = window.innerWidth - MENU_WIDTH - width >= MIN_PAGE_WIDTH;
      if (open && !mobile && room) root.style.setProperty("--assistant-width", `${width}px`);
      else root.style.removeProperty("--assistant-width");
    };
    apply();
    window.addEventListener("resize", apply);
    return () => {
      window.removeEventListener("resize", apply);
      root.style.removeProperty("--assistant-width");
    };
  }, [open, mobile, width]);

  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);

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
    setElapsed(0);
    setBusy(true);
    setError(null);
    setExpiredNotice(false);
    setInput("");
    setMessages((m) => [...m, { role: "user", text: question }]);
    let quota: { retryAfter?: number; daily?: boolean } = {};
    try {
      const res = await fetch("/api/assistant/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation,
          message: question,
          tender_id: contextTender?.id ?? null,
          follow_up: followUp,
          recent: recentDirect(messages),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        conversation?: string;
        expired?: boolean;
        reply?: string;
        sources?: { label: string; href: string }[];
        mode?: "direct" | "ai";
        follow_up?: unknown;
        retry_after?: number;
        daily?: boolean;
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
        const mode = data.mode === "direct" ? "direct" : "ai";
        setMessages((m) => [...m, { role: "assistant", text: plain(reply), sources: data.sources ?? [], mode }]);
        // A direct answer can be followed up ("ומה מהן באיחור?"); after an AI answer, n8n remembers
        setFollowUp(mode === "direct" ? (data.follow_up ?? null) : null);
      } else {
        quota = { retryAfter: data?.retry_after, daily: data?.daily };
        throw new Error(data?.error && ERRORS[data.error] ? data.error : "failed");
      }
    } catch (err) {
      const code = err instanceof Error && ERRORS[err.message] ? err.message : "failed";
      // The question goes back to the input, and leaves the list
      setMessages((m) => (m.at(-1)?.role === "user" && m.at(-1)?.text === question ? m.slice(0, -1) : m));
      setInput(question);
      setError({ code, question, ...(code === "quota" ? quota : {}) });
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
    setFollowUp(null);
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

  // Width by dragging the inner edge (the panel is on the left, so the edge is its right side)
  function startResize(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setWidth(clampWidth(ev.clientX));
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
      setWidth((w) => {
        try {
          localStorage.setItem(WIDTH_KEY, String(w));
        } catch {
          // Not kept; the width still applies now
        }
        return w;
      });
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }
  function resizeByKey(e: React.KeyboardEvent) {
    const step = e.key === "ArrowRight" ? 40 : e.key === "ArrowLeft" ? -40 : 0;
    if (!step) return;
    e.preventDefault();
    const next = clampWidth(width + step);
    setWidth(next);
    try {
      localStorage.setItem(WIDTH_KEY, String(next));
    } catch {
      // Not kept
    }
  }

  const progress = elapsed < 2 ? "בודק את השאלה…" : elapsed < 5 ? "אוסף את הנתונים ומנסח תשובה…" : `מנסח תשובה… (${elapsed} שניות)`;
  const tooLong = input.trim().length > MAX_LENGTH;
  // The saved conversation shows on the launcher only after hydration, like the server render
  const hasConversation = hydrated && messages.length > 0;
  const examples = tender ? (ai ? EXAMPLES_TENDER : EXAMPLES_TENDER_NO_AI) : EXAMPLES_ALL;

  return (
    <>
      {!open && (
        <button
          ref={launcherRef}
          type="button"
          onClick={openPanel}
          aria-label={busy ? "עוזר המכרזים (מנסח תשובה)" : hasConversation ? "עוזר המכרזים (שיחה פתוחה)" : "עוזר המכרזים"}
          title="עוזר המכרזים"
          className="fixed bottom-4 left-4 z-40 inline-flex size-14 items-center justify-center rounded-full bg-accent text-white shadow-dialog transition-colors hover:bg-accent-dark focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-text md:bottom-6 md:left-6"
        >
          {busy ? (
            <Loader2 size={26} strokeWidth={1.75} className="motion-safe:animate-spin" aria-hidden />
          ) : (
            <MessageCircle size={26} strokeWidth={1.75} aria-hidden />
          )}
          {hasConversation && !busy && (
            <span aria-hidden className="absolute top-1 right-1 size-3 rounded-full border-2 border-white bg-ink" />
          )}
        </button>
      )}

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-modal={mobile}
          aria-labelledby="assistant-title"
          onKeyDown={onPanelKeyDown}
          style={mobile ? undefined : { width }}
          className="fixed inset-0 z-50 flex flex-col bg-white text-text motion-safe:animate-fade-in md:inset-auto md:top-12 md:bottom-0 md:left-0 md:z-40 md:border-r md:border-line md:shadow-dialog"
        >
          {!mobile && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="רוחב העוזר"
              aria-valuemin={MIN_WIDTH}
              aria-valuemax={760}
              aria-valuenow={width}
              tabIndex={0}
              title="גרירה משנה את רוחב העוזר"
              onPointerDown={startResize}
              onKeyDown={resizeByKey}
              className="absolute inset-y-0 -right-1.5 z-10 w-3 cursor-col-resize touch-none after:absolute after:inset-y-0 after:right-1.5 after:w-px after:bg-transparent hover:after:bg-accent focus-visible:outline-2 focus-visible:outline-text"
            />
          )}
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
              {/* Minimizing keeps the conversation and its memory; the round button opens it again */}
              <button
                type="button"
                onClick={closePanel}
                aria-label="מזעור העוזר"
                title="מזעור (השיחה נשמרת)"
                className="inline-flex size-11 items-center justify-center rounded-control text-muted hover:bg-surface hover:text-text focus-visible:outline-2 focus-visible:outline-text md:size-9"
              >
                <Minus size={20} strokeWidth={1.75} />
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
                <p className="mb-3 text-body text-muted">
                  {ai ? "אפשר לשאול על תוכן המכרזים ועל מצב העבודה." : "אפשר לשאול על מצב העבודה: משימות, מועדים וסטטוסים."}
                </p>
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
                    {m.mode && (
                      <p className="mt-2 text-small text-muted">{m.mode === "direct" ? "מהנתונים במערכת, בלי AI" : "תשובת AI"}</p>
                    )}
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
                  {progress}
                </li>
              )}
            </ul>
            {error && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-control bg-accent-tint px-3 py-2 text-small text-accent">
                <span>{errorText(error)}</span>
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
              {ai
                ? "שאלות על משימות, מועדים וסטטוסים נענות מהמערכת. שאלות על תוכן המכרזים נשלחות לשירות AI חיצוני, ולכן אין לכתוב בהן שם חברה, שמות לקוחות או מידע פנימי."
                : "העוזר עונה מהנתונים במערכת בלבד. השאלות לא נשלחות לשירות AI."}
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
