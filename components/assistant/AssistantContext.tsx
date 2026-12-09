"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// The tender on screen, so questions asked from a tender page are about that tender (PRD F16)
export type AssistantTender = { id: string; name: string };

type Value = { tender: AssistantTender | null; setTender: (t: AssistantTender | null) => void };

const Context = createContext<Value>({ tender: null, setTender: () => {} });

export function AssistantProvider({ children }: { children: ReactNode }) {
  const [tender, setTender] = useState<AssistantTender | null>(null);
  return <Context.Provider value={{ tender, setTender }}>{children}</Context.Provider>;
}

export const useAssistantTender = () => useContext(Context).tender;

// Rendered by the tender page; clears the context when the page is left
export function AssistantTenderContext({ id, name }: AssistantTender) {
  const { setTender } = useContext(Context);
  useEffect(() => {
    setTender({ id, name });
    return () => setTender(null);
  }, [id, name, setTender]);
  return null;
}
