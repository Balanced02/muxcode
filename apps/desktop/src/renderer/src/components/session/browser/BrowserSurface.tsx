// The page itself (ARCHITECTURE §5.19a, DESIGN §6.14; TF 5.14): the viewed tab's screencast painted into a canvas, and the owner's
// pointer, wheel, keys, IME and clipboard sent back over CDP. The canvas is drawn outside React (frames come up to 60 a second); a
// visually hidden textarea is the page's keyboard focus (the "sink"), so IME, the emoji picker, dictation and the Edit menu all work,
// and every "is the owner typing into a text field?" rule in MuxCode (type-to-focus, permission keys, Esc-back) stands down for it.
//
// Coordinates: frames carry the page viewport they show (CSS px); a point on the canvas maps by viewport width over the canvas's CSS
// width, and input always names the tab of the LAST DRAWN frame, so a click lands on the page the owner saw (C11).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import {
  BROWSER_CURSORS, clampViewport, type BrowserFrame, type BrowserInputEvent, type BrowserPromptAnswer, type BrowserSurfaceSize,
  type BrowserTab, type BrowserView,
} from '@shared/browser';
import { DEFAULT_UI_SCALE, nearestZoomStep } from '@shared/zoom';
import { api } from '../../../lib/api';
import { onBrowserCursor, onBrowserFrame } from '../../../lib/browserFrames';
import type { BrowserCommand, BrowserSurfaceHandle } from '../../../lib/browserSurfaces';
import { cn } from '../../../lib/cn';
import { BROWSER_PAGE_ATTR } from '../../../lib/shortcuts';
import { useAppStore } from '../../../state/appStore';
import { registerViewportResend, useBrowserStore } from '../../../state/browserStore';
import { Spinner } from '../../ui/Spinner';
import { Skeleton } from '../../ui/Surfaces';
import {
  appKeepsCombo, browserCommandFor, buttonsOf, clickCountOf, clipboardActionFor, isImeKey, keyEventFor, modifiersOf, mouseButtonOf,
  pagePoint, wheelDelta, type FrameSpace,
} from './browserInput';
import { DialogCard, FilesCard, promptHost, SelectMenu } from './BrowserPrompts';

/** How long a surface waits after the last resize before telling main (the page re-lays out on each). */
export const SURFACE_RESIZE_DEBOUNCE_MS = 120;
/** The dedupe window for a key and the same action arriving again through the native menu or a DOM clipboard event (C16). */
export const DOUBLE_FIRE_MS = 500;
/** The longest a coalesced move or wheel waits when no animation frame comes (a window that is not being painted). */
export const INPUT_FLUSH_MAX_MS = 32;
/** The longest a watch's first size waits for an animation frame to see the stage hold (a window that is not being painted gets none). */
export const FIRST_SIZE_MAX_WAIT_MS = 100;

const CURSORS: ReadonlySet<string> = new Set(BROWSER_CURSORS);
/** Commands a held key runs once, not on every auto-repeat. Back, Forward and Reload repeat, as in a browser. */
export const ONCE_COMMANDS: ReadonlySet<BrowserCommand> = new Set<BrowserCommand>(['closeTab', 'newTab', 'focusAddress']);

const newSurfaceId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `surface-${Math.random().toString(36).slice(2)}`;

// ---- sizing ---------------------------------------------------------------------------------------------------------------------------

/** The surface's box in a stage of this content size: the stage minus the surface's 1 px border, whole CSS px. */
const surfaceBox = (width: number, height: number) => ({ width: Math.max(0, Math.floor(width - 2)), height: Math.max(0, Math.floor(height - 2)) });

/**
 * The stage's content box as laid out right now (reading it forces the layout, so a chrome change React has committed but the
 * ResizeObserver has not reported yet is in it). Computed style, not the bounding rect: a transform on an ancestor (a panel sliding in)
 * must not count. Undefined where nothing is laid out (jsdom): the ResizeObserver's word stands.
 */
function measureStage(el: HTMLElement): { width: number; height: number } | undefined {
  if (typeof getComputedStyle !== 'function') return undefined;
  const cs = getComputedStyle(el);
  let width = parseFloat(cs.width);
  let height = parseFloat(cs.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return undefined;
  if (cs.boxSizing === 'border-box') {
    const px = (v: string) => parseFloat(v) || 0;
    width -= px(cs.paddingLeft) + px(cs.paddingRight) + px(cs.borderLeftWidth) + px(cs.borderRightWidth);
    height -= px(cs.paddingTop) + px(cs.paddingBottom) + px(cs.borderTopWidth) + px(cs.borderBottomWidth);
  }
  return surfaceBox(width, height);
}

/**
 * Measures the stage (its content box) and reports it to main as this surface's size: MuxCode CSS px minus the surface's 1 px border,
 * the app's UI zoom and the display's device pixel ratio (§5.19a D3). setViewport never goes through the store. Returns the size, for
 * laying the canvas out.
 * - The FIRST size of a watch goes out only once the layout has settled, so a watch starts with exactly one, correct, size (main lays
 *   the tabs out at once for a first size, and holds later ones behind its debounce and the agent hold): `settled` says the chrome has
 *   its shape (BrowserView: main's view is in, so the tab strip is there or not), and the stage then has to keep its size across one
 *   animation frame, measured with a forced layout at that frame (a ResizeObserver reports a frame late, which is how a size from
 *   before the tab strip mounted used to go out first).
 * - After that, 120 ms after the last change (a drag-resize would otherwise re-lay the page out on every frame), again when the zoom or
 *   the display changes, and null on unmount.
 * - A watch released while the window was hidden (browserStore) comes back without the sizes (main forgets them when it lets go): the
 *   last one sent is said again just before the watch starts again, through registerViewportResend.
 */
export function useSurfaceSize(conversationId: string, stage: HTMLElement | null, settled = true): BrowserSurfaceSize | undefined {
  const zoom = useAppStore((s) => nearestZoomStep(s.settings?.uiScale ?? DEFAULT_UI_SCALE));
  const [box, setBox] = useState<{ width: number; height: number }>();
  const [dpr, setDpr] = useState(() => (typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1));
  const surfaceId = useRef<string>(undefined);
  if (!surfaceId.current) surfaceId.current = newSurfaceId();
  const applyBox = (next: { width: number; height: number }) =>
    setBox((prev) => (prev && prev.width === next.width && prev.height === next.height ? prev : next));

  useLayoutEffect(() => {
    const el = stage;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) applyBox(surfaceBox(entry.contentRect.width, entry.contentRect.height));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [stage]);

  // The display's scale (a window moved to another screen) and the zoom both change window.devicePixelRatio.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const update = () => setDpr(window.devicePixelRatio || 1);
    update();
    const mq = typeof window.matchMedia === 'function' ? window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`) : undefined;
    mq?.addEventListener?.('change', update);
    return () => mq?.removeEventListener?.('change', update);
  }, [dpr, zoom]);

  const size = useMemo<BrowserSurfaceSize | undefined>(
    () => (box && box.width > 0 && box.height > 0 ? { width: box.width, height: box.height, zoom, dpr } : undefined),
    [box, zoom, dpr],
  );

  /** The last size this surface told main, and for which session. */
  const sent = useRef<{ conversationId: string; size: BrowserSurfaceSize }>(undefined);
  useEffect(() => {
    if (!size) return;
    const id = surfaceId.current!;
    const send = () => {
      sent.current = { conversationId, size };
      void api.browser.setViewport(conversationId, id, size).catch(() => undefined);
    };
    if (sent.current?.conversationId !== conversationId) {
      if (!settled || !stage) return;
      // Any change before the frame (the size, the chrome) runs this again and cancels it: only a size that held for a frame goes out.
      // The timer is a floor, as for input: an occluded window gets no animation frames, and its page must still get its size.
      const check = () => {
        cancelAnimationFrame(raf);
        clearTimeout(timer);
        const now = measureStage(stage);
        if (now && (now.width !== size.width || now.height !== size.height)) applyBox(now);   // not settled: this runs again for it
        else send();
      };
      const raf = requestAnimationFrame(check);
      const timer = setTimeout(check, FIRST_SIZE_MAX_WAIT_MS);
      return () => {
        cancelAnimationFrame(raf);
        clearTimeout(timer);
      };
    }
    const timer = setTimeout(send, SURFACE_RESIZE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [conversationId, size, settled, stage]);

  useEffect(() => registerViewportResend(conversationId, () => {
    const last = sent.current;
    if (last?.conversationId === conversationId) void api.browser.setViewport(conversationId, surfaceId.current!, last.size).catch(() => undefined);
  }), [conversationId]);

  useEffect(() => {
    const id = surfaceId.current!;
    return () => {
      sent.current = undefined;
      void api.browser.setViewport(conversationId, id, null).catch(() => undefined);
    };
  }, [conversationId]);

  return size;
}

/** The canvas's CSS box: the frame's aspect, contained in the stage and centred (never stretched). */
export function containBox(size: { width: number; height: number }, aspect: number): { width: number; height: number } {
  if (!(aspect > 0) || !(size.width > 0) || !(size.height > 0)) return { width: Math.max(0, size.width), height: Math.max(0, size.height) };
  let width = size.width;
  let height = width / aspect;
  if (height > size.height) {
    height = size.height;
    width = height * aspect;
  }
  return { width, height };
}

// ---- the surface ---------------------------------------------------------------------------------------------------------------------

export interface BrowserSurfaceProps {
  conversationId: string;
  view: BrowserView;
  /** The viewed tab: BrowserView renders a surface only when there is one. */
  tab: BrowserTab;
  /** The stage's measured size (useSurfaceSize); undefined until it has been measured. */
  size?: BrowserSurfaceSize;
  /** The section's registration: its run() and the double-fire guard. */
  surface: RefObject<BrowserSurfaceHandle | null>;
  sinkRef: RefObject<HTMLTextAreaElement | null>;
  /** Runs a browser command (⌘L, ⌘R, ⌘T, ⌘W, ⌘[ / ⌘]) typed in the page. */
  onCommand(command: BrowserCommand): void;
}

interface Drawn {
  tabId: string;
  width: number;          // JPEG px
  height: number;
  viewportWidth: number;  // page CSS px
  viewportHeight: number;
}

interface DownKey {
  event: Extract<BrowserInputEvent, { kind: 'key' }>;
  /** Pressed while ⌘ was held: macOS sends no keyup for it, so one is made when ⌘ goes up (C13). */
  withMeta: boolean;
}

export function BrowserSurface({ conversationId, view, tab, size, surface, sinkRef, onCommand }: BrowserSurfaceProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn>();
  const [pageFocused, setPageFocused] = useState(false);
  const pageFocusedRef = useRef(false);

  // What the event handlers read. A ref, not closures, so a handler never acts on a render-old tab (C11, C12).
  const pipe = useRef({ lastSeq: -1, drawnTabId: undefined as string | undefined, viewportWidth: 0, viewportHeight: 0, drawnCount: 0, dropped: 0 });
  const live = useRef({ tabId: tab.id, dialog: false, fallback: clampViewport(size ?? { width: 1, height: 1, zoom: 1, dpr: 1 }) });
  const dialogPrompt = tab.prompt?.kind === 'dialog' ? tab.prompt : undefined;
  live.current = {
    tabId: tab.id,
    dialog: !!dialogPrompt,
    fallback: view.viewport ?? (size ? clampViewport(size) : { width: 800, height: 600 }),
  };

  // ---- frames: decoded off the main thread, drawn on the next animation frame, the newest wins (§5.19a D4, C12) ----
  useEffect(() => {
    let disposed = false;
    let pending: BrowserFrame | undefined;
    let decoding = false;
    let ready: { bitmap: ImageBitmap; frame: BrowserFrame } | undefined;
    let raf = 0;
    const st = pipe.current;
    // Read from the store at receipt, not from a React ref: a tab switch applies there (optimistically) before any re-render.
    const viewedNow = () => useBrowserStore.getState().views[conversationId]?.viewedTabId;
    const mark = (canvas: HTMLCanvasElement) => {
      canvas.dataset.framesDropped = String(st.dropped);
    };

    const draw = () => {
      raf = 0;
      const r = ready;
      ready = undefined;
      const canvas = canvasRef.current;
      if (!r) return;
      if (disposed || !canvas || r.frame.seq <= st.lastSeq || r.frame.tabId !== viewedNow()) {
        r.bitmap.close();
        return;
      }
      if (canvas.width !== r.bitmap.width || canvas.height !== r.bitmap.height) {
        canvas.width = r.bitmap.width;
        canvas.height = r.bitmap.height;
      }
      canvas.getContext('2d')?.drawImage(r.bitmap, 0, 0);
      r.bitmap.close();
      const f = r.frame;
      st.lastSeq = f.seq;
      st.drawnCount += 1;
      const tabChanged = st.drawnTabId !== f.tabId;
      st.drawnTabId = f.tabId;
      st.viewportWidth = f.viewportWidth;
      st.viewportHeight = f.viewportHeight;
      canvas.dataset.frameSeq = String(f.seq);
      canvas.dataset.framesDrawn = String(st.drawnCount);
      canvas.dataset.tabId = f.tabId;
      canvas.dataset.viewportWidth = String(f.viewportWidth);
      canvas.dataset.viewportHeight = String(f.viewportHeight);
      mark(canvas);
      if (tabChanged) canvas.style.cursor = 'default';
      // React hears only what changes the layout: the tab, the page viewport, the JPEG's size.
      setDrawn((prev) => prev && prev.tabId === f.tabId && prev.width === f.width && prev.height === f.height
        && prev.viewportWidth === f.viewportWidth && prev.viewportHeight === f.viewportHeight
        ? prev
        : { tabId: f.tabId, width: f.width, height: f.height, viewportWidth: f.viewportWidth, viewportHeight: f.viewportHeight });
    };

    const pump = () => {
      if (decoding || disposed || !pending) return;
      const frame = pending;
      pending = undefined;
      decoding = true;
      Promise.resolve()
        .then(() => createImageBitmap(new Blob([frame.data as BlobPart], { type: 'image/jpeg' })))
        .then((bitmap) => {
          if (disposed || frame.seq <= st.lastSeq || frame.tabId !== viewedNow()) {
            bitmap.close();
            st.dropped += 1;
            return;
          }
          if (ready) {
            ready.bitmap.close();
            st.dropped += 1;
          }
          ready = { bitmap, frame };
          if (!raf) raf = requestAnimationFrame(draw);
        })
        .catch(() => undefined)
        .finally(() => {
          decoding = false;
          pump();
        });
    };

    const off = onBrowserFrame(conversationId, (frame) => {
      if (disposed || !frame.data?.length) return;
      if (frame.tabId !== viewedNow() || frame.seq <= st.lastSeq) return;
      if (pending) st.dropped += 1;   // replaced before it was decoded: never drawn
      pending = frame;
      pump();
    });
    return () => {
      disposed = true;
      off();
      if (raf) cancelAnimationFrame(raf);
      ready?.bitmap.close();
      ready = undefined;
    };
  }, [conversationId]);

  // ---- the page's cursor, for the drawn tab only (D13) ----
  useEffect(() => onBrowserCursor(conversationId, (update) => {
    const canvas = canvasRef.current;
    if (!canvas || update.tabId !== pipe.current.drawnTabId) return;
    canvas.style.cursor = CURSORS.has(update.cursor) ? update.cursor : 'default';
  }), [conversationId]);
  useEffect(() => {
    if (canvasRef.current) canvasRef.current.style.cursor = 'default';
  }, [view.viewedTabId]);

  // ---- input ----
  const input = usePageInput({ conversationId, canvasRef, boxRef, sinkRef, pipe, live, surface, onCommand });

  const switching = !!drawn && drawn.tabId !== tab.id;
  const aspect = drawn ? drawn.width / drawn.height : live.current.fallback.width / live.current.fallback.height;
  const css = size ? containBox(size, aspect) : undefined;
  const select = tab.prompt?.kind === 'select' ? tab.prompt : undefined;
  const files = tab.prompt?.kind === 'files' ? tab.prompt : undefined;
  const host = promptHost(tab.url);
  const answer = useBrowserStore((s) => s.answer);
  const reply = (promptId: string, a: BrowserPromptAnswer) => void answer(conversationId, tab.id, promptId, a);
  const scale = css && drawn ? css.width / drawn.viewportWidth : css ? css.width / live.current.fallback.width : 1;

  // A dialog takes the keyboard only when the owner was already in the page (a dialog Claude's action opened must not pull it away).
  const dialogAutoFocus = useMemo(() => pageFocusedRef.current, [dialogPrompt?.id]);   // read once per dialog
  const hintId = `browser-hint-${conversationId}`;

  return (
    <>
      <div
        ref={boxRef}
        // Flush with the stage: no card radius, shadow or frame (they made the page read as a picture). The 1 px border slot the size
        // math reserves (useSurfaceSize) stays, transparent, and carries the focus colour while the page has the keyboard: a quiet edge
        // that says where keys go without a thick ring around the whole page.
        className={cn(
          'relative shrink-0 overflow-hidden border bg-surface transition-colors duration-150',
          pageFocused ? 'border-[var(--mux-focus)]' : 'border-transparent',
        )}
        style={css ? { width: css.width + 2, height: css.height + 2 } : { width: '100%', height: '100%' }}
        data-testid="browser-surface"
        data-page-focused={pageFocused || undefined}
      >
        <canvas
          ref={canvasRef}
          tabIndex={-1}
          aria-hidden
          data-testid="browser-canvas"
          className={cn('block', switching && 'opacity-60')}
          style={css ? { width: css.width, height: css.height } : undefined}
          {...input.canvasHandlers}
        />
        <textarea
          ref={sinkRef}
          {...{ [BROWSER_PAGE_ATTR]: '' }}
          data-testid="browser-input"
          aria-label={`Web page: ${tab.title || host}`}
          aria-describedby={hintId}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          rows={1}
          tabIndex={0}
          className="absolute top-0 left-0 size-px resize-none overflow-hidden border-0 bg-transparent p-0 opacity-0 outline-none"
          onFocus={() => {
            pageFocusedRef.current = true;
            setPageFocused(true);
          }}
          onBlur={() => {
            pageFocusedRef.current = false;
            setPageFocused(false);
            input.onSinkBlur();
          }}
          {...input.sinkHandlers}
        />
        <span id={hintId} className="sr-only">Keys go to the page. ⌘L goes to the address bar, F6 leaves the page.</span>
        {!drawn && <Skeleton className="absolute inset-0 size-full" rounded="sm" />}
        {switching && <Spinner size={12} className="absolute top-2 right-2 text-text-2" label="Loading the tab" />}
        {dialogPrompt && <div aria-hidden className="absolute inset-0 bg-scrim/50" data-testid="browser-dialog-scrim" />}
        {select && css && (
          <SelectMenu
            key={select.id}
            prompt={select}
            scale={scale}
            origin={{ left: 0, top: 0 }}
            onAnswer={(a) => reply(select.id, a)}
            onClosed={() => sinkRef.current?.focus({ preventScroll: true })}
          />
        )}
      </div>
      {dialogPrompt && (
        <DialogCard
          key={dialogPrompt.id}
          prompt={dialogPrompt}
          host={host}
          autoFocus={dialogAutoFocus}
          onAnswer={(a) => {
            const hadFocus = !!document.activeElement?.closest('[data-testid="browser-dialog"]');
            reply(dialogPrompt.id, a);
            if (hadFocus) sinkRef.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {!dialogPrompt && files && <FilesCard key={files.id} prompt={files} host={host} onAnswer={(a) => reply(files.id, a)} />}
    </>
  );
}

// ---- input capture -------------------------------------------------------------------------------------------------------------------

interface PageInputOptions {
  conversationId: string;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  boxRef: RefObject<HTMLDivElement | null>;
  sinkRef: RefObject<HTMLTextAreaElement | null>;
  pipe: RefObject<{ drawnTabId?: string; viewportWidth: number; viewportHeight: number }>;
  live: RefObject<{ tabId: string; dialog: boolean; fallback: { width: number; height: number } }>;
  surface: RefObject<BrowserSurfaceHandle | null>;
  onCommand(command: BrowserCommand): void;
}

/**
 * Pointer, wheel, keys, IME and clipboard → api.browser.input / clipboard / navigate, fire-and-forget (never through the store), in
 * order: moves and wheel are coalesced to one per animation frame and flushed before anything else is sent. Non-move input turns
 * Follow off at once (optimistically; main does the same from the input itself).
 */
function usePageInput(o: PageInputOptions) {
  const opts = useRef(o);
  opts.current = o;

  const state = useRef({
    move: undefined as { x: number; y: number; buttons: number; modifiers: number } | undefined,
    wheel: undefined as { x: number; y: number; deltaX: number; deltaY: number; modifiers: number } | undefined,
    raf: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    last: { x: 0, y: 0 },
    held: new Map<number, { x: number; y: number }>(),
    downKeys: new Map<string, DownKey>(),
    composing: false,
    capturing: false,
  });

  /**
   * The tab input goes to, and the page space to map it in. Normally the drawn frame's tab (C11): the owner acts on what they see, so
   * after a follow jump whose first frame has not been drawn yet, input still goes to the tab they were using (and main views it again).
   * While following is OFF, though, the view only moves because the owner moved it (a chip, + / ⌘T, a close, their own popup). Then the
   * drawn frame is a stale picture of the tab they just left: a pointer aimed at it goes nowhere until the picked tab has drawn (else the
   * click would switch the view back, and a ⌘W right after it would close the wrong tab), and keys go to the tab they picked.
   */
  const target = (pointer = false): { tabId: string; space?: FrameSpace } | undefined => {
    const { pipe, live, canvasRef, conversationId } = opts.current;
    const view = useBrowserStore.getState().views[conversationId];
    const viewed = view?.viewedTabId ?? live.current?.tabId;
    const drawn = pipe.current?.drawnTabId;
    const ownerSwitching = !!view && !view.follow && !!drawn && !!viewed && drawn !== viewed;
    if (ownerSwitching && pointer) return undefined;
    const tabId = ownerSwitching ? viewed : drawn ?? live.current?.tabId;
    if (!tabId) return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return { tabId };
    const r = canvas.getBoundingClientRect();
    const vw = pipe.current?.viewportWidth || live.current?.fallback.width || 0;
    const vh = pipe.current?.viewportHeight || live.current?.fallback.height || 0;
    return { tabId, space: { left: r.left, top: r.top, width: r.width, height: r.height, viewportWidth: vw, viewportHeight: vh } };
  };

  const send = (event: BrowserInputEvent) => {
    const { conversationId, live } = opts.current;
    if (live.current?.dialog) return;   // nothing reaches a page that shows a dialog (main drops it too)
    const t = target(event.kind === 'mouse' || event.kind === 'wheel');
    if (!t) return;
    if (!(event.kind === 'mouse' && event.type === 'move')) useBrowserStore.getState().ownerActed(conversationId, t.tabId);
    void api.browser.input(conversationId, t.tabId, event).catch(() => undefined);
  };

  const flush = () => {
    const s = state.current;
    if (s.raf) {
      cancelAnimationFrame(s.raf);
      s.raf = 0;
    }
    if (s.timer !== undefined) {
      clearTimeout(s.timer);
      s.timer = undefined;
    }
    const move = s.move;
    const wheel = s.wheel;
    s.move = undefined;
    s.wheel = undefined;
    if (move) send({ kind: 'mouse', type: 'move', x: move.x, y: move.y, button: 'none', buttons: move.buttons, clickCount: 0, modifiers: move.modifiers });
    if (wheel && (wheel.deltaX || wheel.deltaY)) send({ kind: 'wheel', ...wheel });
  };
  /**
   * Coalesces moves and wheel to one per animation frame. The timer is a floor, not a second rate: an occluded or background window
   * gets no animation frames, and the owner's scroll must not wait for the window to be painted again.
   */
  const schedule = () => {
    const s = state.current;
    if (!s.raf) s.raf = requestAnimationFrame(() => {
      s.raf = 0;
      flush();
    });
    if (s.timer === undefined) s.timer = setTimeout(() => {
      s.timer = undefined;
      flush();
    }, INPUT_FLUSH_MAX_MS);
  };

  const point = (e: { clientX: number; clientY: number }) => {
    const space = target(true)?.space;
    return space ? pagePoint(e.clientX, e.clientY, space) : { x: 0, y: 0 };
  };

  const focusSink = (at?: { x: number; y: number }) => {
    const { sinkRef, boxRef } = opts.current;
    const sink = sinkRef.current;
    if (!sink) return;
    // The sink sits where the owner clicked, so an IME's candidate window opens next to the text being typed.
    const box = boxRef.current?.getBoundingClientRect();
    if (at && box) {
      sink.style.left = `${Math.max(0, Math.min(box.width - 2, at.x - box.left))}px`;
      sink.style.top = `${Math.max(0, Math.min(box.height - 2, at.y - box.top))}px`;
    }
    if (document.activeElement !== sink) sink.focus({ preventScroll: true });
  };

  // Wheel needs a non-passive native listener (React's is passive, and a page scroll must not also scroll MuxCode).
  useEffect(() => {
    const canvas = o.canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const t = target(true);
      if (!t?.space) return;
      const at = pagePoint(e.clientX, e.clientY, t.space);
      const d = wheelDelta(e, t.space);
      const s = state.current;
      if (s.move) flush();
      s.last = at;
      s.wheel = s.wheel
        ? { x: at.x, y: at.y, deltaX: s.wheel.deltaX + d.deltaX, deltaY: s.wheel.deltaY + d.deltaY, modifiers: modifiersOf(e) }
        : { x: at.x, y: at.y, deltaX: d.deltaX, deltaY: d.deltaY, modifiers: modifiersOf(e) };
      schedule();
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
    // The canvas element lives as long as the surface.
  }, [o.canvasRef]);

  // Edit › Undo / Redo clicked in the menu reach the sink as beforeinput history events: they become ⌘Z / ⌘⇧Z for the page.
  useEffect(() => {
    const sink = o.sinkRef.current;
    if (!sink) return;
    const onBeforeInput = (e: Event) => {
      const type = (e as InputEvent).inputType;
      if (type !== 'historyUndo' && type !== 'historyRedo') return;
      e.preventDefault();
      const shift = type === 'historyRedo';
      const base = { key: shift ? 'Z' : 'z', code: 'KeyZ', keyCode: 90, location: 0 as const, repeat: false, modifiers: 4 | (shift ? 8 : 0) };
      send({ kind: 'key', type: 'down', ...base });
      send({ kind: 'key', type: 'up', ...base });
    };
    sink.addEventListener('beforeinput', onBeforeInput);
    return () => sink.removeEventListener('beforeinput', onBeforeInput);
  }, [o.sinkRef]);

  useEffect(() => () => {
    if (state.current.raf) cancelAnimationFrame(state.current.raf);
    if (state.current.timer !== undefined) clearTimeout(state.current.timer);
  }, []);

  const releaseAll = () => {
    const s = state.current;
    flush();
    for (const [code, k] of s.downKeys) {
      send({ ...k.event, type: 'up', text: undefined, repeat: false, modifiers: 0 });
      s.downKeys.delete(code);
    }
    for (const [button, at] of s.held) {
      send({ kind: 'mouse', type: 'up', x: at.x, y: at.y, button: mouseButtonOf(button), buttons: 0, clickCount: 1, modifiers: 0 });
    }
    s.held.clear();
    if (s.composing) {
      s.composing = false;
      send({ kind: 'ime', type: 'cancel' });
    }
  };

  const clipboard = (action: 'copy' | 'cut' | 'paste') => {
    const { conversationId, live } = opts.current;
    if (live.current?.dialog) return;
    const t = target();
    if (!t) return;
    useBrowserStore.getState().ownerActed(conversationId, t.tabId);
    void api.browser.clipboard(conversationId, t.tabId, action).catch(() => undefined);
  };

  const canvasHandlers = {
    onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
        state.current.capturing = true;
      } catch {
        // an already-released pointer: nothing to capture
      }
    },
    onPointerUp: () => {
      state.current.capturing = false;
    },
    onMouseDown: (e: MouseEvent<HTMLCanvasElement>) => {
      e.preventDefault();   // the canvas never takes focus or starts a selection: the page does
      focusSink({ x: e.clientX, y: e.clientY });
      if (opts.current.live.current?.dialog) {
        e.stopPropagation();
        return;
      }
      if (e.button === 3 || e.button === 4) return;   // back / forward act on release, as history (below)
      if (!target(true)) return;   // the owner's picked tab has not drawn yet: no press (and so no release) on the stale picture
      flush();
      const at = point(e);
      state.current.last = at;
      state.current.held.set(e.button, at);
      send({
        kind: 'mouse', type: 'down', x: at.x, y: at.y, button: mouseButtonOf(e.button), buttons: buttonsOf(e.buttons),
        clickCount: clickCountOf(e.detail), modifiers: modifiersOf(e),
      });
    },
    onMouseMove: (e: MouseEvent<HTMLCanvasElement>) => {
      const at = point(e);
      state.current.last = at;
      if (state.current.wheel) flush();
      state.current.move = { x: at.x, y: at.y, buttons: buttonsOf(e.buttons), modifiers: modifiersOf(e) };
      schedule();
    },
    onMouseUp: (e: MouseEvent<HTMLCanvasElement>) => {
      if (e.button === 3 || e.button === 4) {
        const { conversationId } = opts.current;
        const t = target();
        if (t && !opts.current.live.current?.dialog) {
          useBrowserStore.getState().ownerActed(conversationId, t.tabId);
          void useBrowserStore.getState().navigate(conversationId, t.tabId, { kind: e.button === 3 ? 'back' : 'forward' });
        }
        return;
      }
      if (!state.current.held.has(e.button)) return;
      flush();
      const at = point(e);
      state.current.held.delete(e.button);
      send({
        kind: 'mouse', type: 'up', x: at.x, y: at.y, button: mouseButtonOf(e.button), buttons: buttonsOf(e.buttons),
        clickCount: clickCountOf(e.detail), modifiers: modifiersOf(e),
      });
    },
    onMouseLeave: () => {
      const s = state.current;
      if (s.capturing || s.held.size) return;
      // Off the page: its hover states end, as they would in a browser window.
      s.move = { x: -1, y: -1, buttons: 0, modifiers: 0 };
      schedule();
    },
    onContextMenu: (e: MouseEvent<HTMLCanvasElement>) => e.preventDefault(),
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const n = e.nativeEvent;
    const { surface, live, onCommand } = opts.current;
    if (n.defaultPrevented) return;                                   // 1. someone (a shortcut) already has it
    if (isImeKey(n)) return;                                          // 2. the IME has it; composition events carry the text
    const command = browserCommandFor(n);
    if (command) {                                                    // 3. the browser's own keys
      e.preventDefault();
      e.stopPropagation();
      if (n.repeat && ONCE_COMMANDS.has(command)) return;             // a held ⌘W closes one tab, a held ⌘T opens one
      surface.current?.noteRan(command);
      onCommand(command);
      return;
    }
    const clip = clipboardActionFor(n);
    if (clip) {                                                       // 4. the clipboard channel (never Chrome's own clipboard)
      e.preventDefault();
      e.stopPropagation();
      surface.current?.noteRan(clip);
      clipboard(clip);
      return;
    }
    if (appKeepsCombo(n)) return;                                     // 5. MuxCode's and the system's: unprevented, so they run
    e.preventDefault();                                               // 6. the page's
    e.stopPropagation();
    if (live.current?.dialog) return;
    const event = keyEventFor(n, 'down');
    if (!event) return;
    flush();
    state.current.downKeys.set(n.code || n.key, { event, withMeta: n.metaKey });
    send(event);
  };

  const onKeyUp = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const n = e.nativeEvent;
    const s = state.current;
    const id = n.code || n.key;
    const known = s.downKeys.get(id);
    if (!known) return;
    e.preventDefault();
    e.stopPropagation();
    if (n.key === 'Meta') {
      // macOS sends no keyup for a key pressed while ⌘ was down (C13): release those first, then ⌘ itself.
      for (const [code, k] of s.downKeys) {
        if (code === id || !k.withMeta) continue;
        s.downKeys.delete(code);
        send({ ...k.event, type: 'up', text: undefined, repeat: false, modifiers: modifiersOf(n) });
      }
    }
    s.downKeys.delete(id);
    const up = keyEventFor(n, 'up');
    if (up) send(up);
  };

  const clearSink = () => {
    const sink = opts.current.sinkRef.current;
    if (sink && sink.value) sink.value = '';
  };

  const sinkHandlers = {
    onKeyDown,
    onKeyUp,
    onCompositionStart: () => {
      state.current.composing = true;
    },
    onCompositionUpdate: (e: React.CompositionEvent<HTMLTextAreaElement>) => {
      const text = e.data ?? '';
      send({ kind: 'ime', type: 'update', text, selectionStart: text.length, selectionEnd: text.length });
    },
    onCompositionEnd: (e: React.CompositionEvent<HTMLTextAreaElement>) => {
      state.current.composing = false;
      const text = e.data ?? '';
      send(text ? { kind: 'ime', type: 'commit', text } : { kind: 'ime', type: 'cancel' });
      clearSink();
    },
    onInput: (e: React.FormEvent<HTMLTextAreaElement>) => {
      if (state.current.composing) return;
      const ie = e.nativeEvent as InputEvent;
      // Text that came without a key the page saw: the emoji picker, dictation, a press-and-hold accent.
      if ((ie.inputType === 'insertText' || ie.inputType === 'insertReplacementText') && ie.data) send({ kind: 'ime', type: 'commit', text: ie.data });
      clearSink();
    },
    onCopy: (e: React.ClipboardEvent<HTMLTextAreaElement>) => domClipboard(e, 'copy'),
    onCut: (e: React.ClipboardEvent<HTMLTextAreaElement>) => domClipboard(e, 'cut'),
    onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => domClipboard(e, 'paste'),
  };

  /** The Edit menu's Copy / Cut / Paste (or a key it fired anyway): once, even right after the same key (C16). */
  function domClipboard(e: React.ClipboardEvent<HTMLTextAreaElement>, action: 'copy' | 'cut' | 'paste') {
    e.preventDefault();
    e.stopPropagation();
    const surface = opts.current.surface.current;
    if (surface?.ranRecently(action, DOUBLE_FIRE_MS)) return;
    surface?.noteRan(action);
    clipboard(action);
  }

  return { canvasHandlers, sinkHandlers, onSinkBlur: releaseAll };
}
