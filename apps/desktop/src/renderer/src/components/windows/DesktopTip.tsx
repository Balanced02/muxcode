// The one-time desktop tip (DESIGN §6.20, direction B, sample png/b-7 "The one-time desktop tip"): a session window says how to put it
// on another desktop, which MuxCode cannot do for it — macOS has no public API that places a window on a desktop, so the owner drags it
// there in macOS Mission Control or makes it full screen. It is a card under the traffic lights (it names the green button), over the
// session's header, and it takes neither the focus nor the keyboard: the owner may start typing at once.
//
// One time: it shows in a session window until the owner says Got it (or Esc inside it), in any session window, and then never again —
// a relaunch included. The acknowledgement is this origin's localStorage, which every MuxCode window shares, and the other windows hear
// it (`storage`), so Got it in one hides it in all of them. A session window closed without Got it shows it again in the next one: the
// owner has not read it yet. The main window never shows it.

import { Layers2 } from 'lucide-react';
import { useCallback, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../ui/Button';
import { Kbd } from '../ui/Kbd';

/** localStorage: '1' once the owner said Got it to the desktop tip (the session windows' own namespace, like `rightPanelOpen`). */
export const DESKTOP_TIP_SEEN_KEY = 'muxcode.popout.desktopTipSeen';

/** Whether the owner has already said Got it (an unreadable storage reads as not yet: the tip is harmless, a lost one is not). */
export function desktopTipSeen(): boolean {
  try {
    return window.localStorage.getItem(DESKTOP_TIP_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** The tip's state in this page: shown until Got it here, or in another window (`storage`). */
export function useDesktopTip(): { show: boolean; dismiss: () => void } {
  const [seen, setSeen] = useState(desktopTipSeen);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === DESKTOP_TIP_SEEN_KEY && desktopTipSeen()) setSeen(true);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const dismiss = useCallback(() => {
    try {
      window.localStorage.setItem(DESKTOP_TIP_SEEN_KEY, '1');
    } catch {
      // Not kept: this page still hides it, and the next window says it again.
    }
    setSeen(true);
  }, []);
  return { show: !seen, dismiss };
}

export function DesktopTip() {
  const { show, dismiss } = useDesktopTip();
  const titleId = useId();
  const bodyId = useId();
  if (!show || typeof document === 'undefined') return null;
  return createPortal(
    <section
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        dismiss();
      }}
      className={
        // Under the 40 px title bar, 4 px into it as drawn; above the session (z-40 layers) and below dialogs (z-50), toasts and menus.
        'no-drag fixed top-9 left-4 z-[45] w-[400px] max-w-[calc(100vw-32px)] animate-pop-in overflow-hidden rounded-modal border '
        + 'border-border-strong bg-elevated text-text shadow-popover'
      }
      data-testid="desktop-tip"
    >
      <div className="px-4 pt-3.5 pb-3">
        <div className="flex items-center gap-2">
          <Layers2 aria-hidden size={15} strokeWidth={2} className="shrink-0 text-primary-text" />
          <h2 id={titleId} className="text-[13.5px] leading-5 font-semibold">Give this window a desktop of its own</h2>
        </div>
        <p id={bodyId} className="mt-1.5 text-[12.5px] leading-[1.55] text-text-2">
          To put this window on another desktop, open macOS Mission Control (⌃↑) and drag it there, or make it full screen for a desktop
          of its own.
        </p>
        <ul className="flex flex-col">
          <li className="flex items-start gap-2 pt-2 text-[12px] leading-normal text-text-2">
            <span className="flex w-7 shrink-0"><Kbd className="mt-px">⌃↑</Kbd></span>
            <span>
              macOS Mission Control: drag this window onto a desktop, or onto <b className="font-medium text-text">+</b>
            </span>
          </li>
          <li className="flex items-start gap-2 pt-2 text-[12px] leading-normal text-text-2">
            {/* The green traffic light, drawn as TitleBar draws the lights (macOS's own colour, not a theme token). */}
            <span aria-hidden className="flex w-7 shrink-0 pt-[5px] pl-0.5"><span className="size-[9px] rounded-full bg-[#28C840]" /></span>
            <span>Green button › Enter Full Screen: a desktop of its own</span>
          </li>
        </ul>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border bg-elevated-footer px-3 py-2.5">
        <p className="min-w-0 text-[11px] leading-[1.45] text-text-3" data-testid="desktop-tip-assign">
          Leave the Dock icon’s Options › Assign To at None: “This Desktop” keeps every MuxCode window on one desktop.
        </p>
        <Button size="sm" onClick={dismiss} data-testid="desktop-tip-dismiss">Got it</Button>
      </div>
    </section>,
    document.body,
  );
}
