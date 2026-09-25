// The key echo (DESIGN §6.8 Inbox): after a digit on a question, "3 picked Both · ↵ sends it and moves on to Invoice export fixes",
// so the owner sees what the key did and what ↵ will do next. Decorative (aria-hidden): the live region announces decisions. It never
// outgrows the detail pane (one pane at 520 px): where ↵ goes truncates first, what was picked keeps up to half, the key caps stay.

export interface KeyEchoState {
  key: string;
  picked: string;
  /** The digit took a multi-select option back: "removed X", not "picked X". */
  off?: boolean;
  /** Set when the question has an answer: where ↵ goes next (undefined: nothing after this). */
  next?: string | null;
}

export function KeyEcho({ echo }: { echo: KeyEchoState | null }) {
  if (!echo) return null;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute bottom-16 left-1/2 z-10 flex h-[38px] max-w-[calc(100%-32px)] -translate-x-1/2 items-center gap-2.5 rounded-[11px] border border-border-strong bg-elevated pr-3.5 pl-2 text-[12.5px] whitespace-nowrap text-text-2 shadow-popover"
      data-testid="inbox-key-echo"
    >
      <kbd className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-chip border border-primary bg-primary px-1 font-mono text-[12.5px] font-semibold text-on-primary">{echo.key}</kbd>
      <span className="max-w-[50%] shrink-0 truncate">{echo.off ? 'removed' : 'picked'} <b className="font-semibold text-text">{echo.picked}</b></span>
      {echo.next !== undefined && (
        <>
          <span className="shrink-0 text-text-4">·</span>
          <kbd className="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-chip border border-border bg-surface-2 px-1 font-mono text-[12.5px] text-text-3">↵</kbd>
          <span className="min-w-0 truncate">{echo.next ? <>sends it and moves on to <b className="font-semibold text-text">{echo.next}</b></> : 'sends it'}</span>
        </>
      )}
    </div>
  );
}
