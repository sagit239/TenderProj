"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";

type ToastKind = "info" | "error";
// An optional link next to the message, e.g. "הצגה" to the item that was just added;
// external links (e.g. to Google Drive) open in a new tab
type ToastAction = { label: string; href: string; external?: boolean };
type ToastState = { id: number; message: string; kind: ToastKind; actions: ToastAction[] } | null;
type ShowToast = (message: string, kind?: ToastKind, action?: ToastAction | ToastAction[]) => void;

const ToastContext = createContext<ShowToast>(() => {});

// Short message at the bottom of the screen; errors and messages with a link stay a little longer
// raised: on phones the message sits above the fixed assistant button
export function ToastProvider({ children, raised = false }: { children: ReactNode; raised?: boolean }) {
  const [toast, setToast] = useState<ToastState>(null);
  const nextId = useRef(0);

  const show = useCallback<ShowToast>((message, kind = "info", action) => {
    nextId.current += 1;
    const actions = action === undefined ? [] : Array.isArray(action) ? action : [action];
    setToast({ id: nextId.current, message, kind, actions });
  }, []);

  useEffect(() => {
    if (!toast) return;
    // Messages with links stay longer; external links (Drive) stay long enough to be clicked
    const hasLinks = toast.actions.length > 0;
    const ms = toast.actions.some((a) => a.external) ? 15000 : toast.kind === "error" || hasLinks ? 7000 : 3500;
    const timer = setTimeout(() => setToast(null), ms);
    return () => clearTimeout(timer);
  }, [toast]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed inset-x-4 ${raised ? "bottom-24 md:bottom-4" : "bottom-4"} z-50 flex justify-center`}
      >
        {toast && (
          <p
            key={toast.id}
            className={[
              "flex max-w-[480px] flex-wrap items-center gap-x-3 rounded-control px-4 py-2.5 text-body font-medium shadow-dialog motion-safe:animate-fade-in",
              toast.kind === "error" ? "bg-accent-tint text-accent" : "bg-text text-white",
              toast.actions.length > 0 ? "pointer-events-auto" : "",
            ].join(" ")}
          >
            {toast.message}
            {toast.actions.map((action) =>
              action.external ? (
                <a
                  key={action.href}
                  href={action.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center font-semibold underline md:min-h-0"
                >
                  {action.label}
                </a>
              ) : (
                <Link
                  key={action.href}
                  href={action.href}
                  scroll={false}
                  onClick={() => setToast(null)}
                  className="inline-flex min-h-11 items-center font-semibold underline md:min-h-0"
                >
                  {action.label}
                </Link>
              ),
            )}
          </p>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
