// Lets a view replace the title-bar centre (e.g. onboarding step dots, Mission Control "11 sessions · 4 projects") without
// App knowing about it: render <TitleBarCenter>…</TitleBarCenter> anywhere inside AppShell; it portals into the bar and hides
// the default centre (the session title and project, R1) while mounted.

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface SlotContext {
  slot: HTMLElement | null;
  setSlot(el: HTMLElement | null): void;
  claims: number;
  claim(): () => void;
}

const Ctx = createContext<SlotContext | null>(null);

export function TitleBarSlotProvider({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [claims, setClaims] = useState(0);
  const claim = useCallback(() => {
    setClaims((n) => n + 1);
    return () => setClaims((n) => n - 1);
  }, []);
  const value = useMemo(() => ({ slot, setSlot, claims, claim }), [slot, claims, claim]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTitleBarSlot(): SlotContext | null {
  return useContext(Ctx);
}

/** Replace the title-bar centre while mounted. Renders nothing outside an AppShell. */
export function TitleBarCenter({ children }: { children: ReactNode }) {
  const ctx = useContext(Ctx);
  const claim = ctx?.claim;
  useLayoutEffect(() => (claim ? claim() : undefined), [claim]);
  if (!ctx?.slot) return null;
  return createPortal(children, ctx.slot);
}
