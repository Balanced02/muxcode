// The browser mirror (MuxCode addition; ARCHITECTURE §5.19a, DESIGN §6.14): a live picture of the page the agent is on, in the Browser
// tab (⌘7) or the right panel's dock (⌘⇧J) — one component, `variant` apart, like TerminalView.
//
// Both can be open on one session at once; `browserStore.watch` is reference counted so the first to unmount does not stop the other's
// stream.
//
// It is a mirror, not a browser. The agent's Chrome is a separate app holding the profile's sign-ins, and an embedded Electron view
// would be Electron's own Chromium with an empty cookie jar — signed in to nothing. So the panel paints CDP screencast frames of the
// real page instead, and stays read-only: the agent is the one live writer, and a human clicking into a page mid-action would break that.

import { AppWindowMac, ChevronDown, MonitorOff } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { cn } from '../../../lib/cn';
import { useBrowserStore, useBrowserView } from '../../../state/browserStore';
import { onBrowserFrame } from '../../../lib/browserFrames';
import { useUiStore } from '../../../state/uiStore';
import { PanelIconButton } from '../../panels/PanelIconButton';
import { BG_TERMINAL_HEADER, TEXT_ICON_MID, TEXT_STRONG_MID } from '../../panels/panelStyles';
import { EmptyState } from '../../ui/Surfaces';

export interface BrowserViewProps {
  conversationId: string;
  variant: 'dock' | 'tab';
}

export function BrowserView({ conversationId, variant }: BrowserViewProps) {
  const watch = useBrowserStore((s) => s.watch);
  const unwatch = useBrowserStore((s) => s.unwatch);
  const view = useBrowserView(conversationId);

  // Mounting starts the screencast and unmounting stops it, so a tab nobody is looking at costs nothing on the Chrome side either.
  useEffect(() => {
    void watch(conversationId);
    return () => {
      void unwatch(conversationId);
    };
  }, [conversationId, watch, unwatch]);

  return (
    <section aria-label="Browser" className="flex min-h-0 flex-1 flex-col" data-testid={`browser-${variant}`}>
      {variant === 'dock' ? <DockHeader view={view} /> : <PageLine view={view} />}
      <div className={cn('relative flex min-h-0 flex-1 items-center justify-center bg-surface-2', variant === 'tab' ? 'p-3' : 'p-2')}>
        {view?.streaming ? <Frames conversationId={conversationId} /> : <NotStreaming hasProfile={view !== undefined} size={variant === 'tab' ? 'md' : 'sm'} />}
      </div>
    </section>
  );
}

/**
 * The dock's own header, like the terminal dock's: what it is, where it is, and the way to put it away. The URL rather than the title,
 * because in a 360 px column the address is what tells you the agent has moved.
 */
function DockHeader({ view }: { view?: { url?: string; title?: string; tabs: number; streaming: boolean } }) {
  return (
    <header className={cn('flex h-8 shrink-0 items-center gap-2 border-b border-border-soft pr-1.5 pl-2.5', BG_TERMINAL_HEADER)}>
      <AppWindowMac size={13} strokeWidth={2} aria-hidden className={cn('shrink-0', TEXT_ICON_MID)} />
      <span className={cn('shrink-0 text-[11.5px] font-semibold', TEXT_STRONG_MID)}>Browser</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-text-4">{view?.streaming ? view.url : ''}</span>
      {view?.streaming && view.tabs > 1 && <span className="shrink-0 font-mono text-[10.5px] text-text-4 tabular">{view.tabs} tabs</span>}
      <PanelIconButton
        icon={ChevronDown}
        label="Hide browser"
        shortcut="⌘⇧J"
        onClick={() => useUiStore.getState().setBrowserDockOpen(false)}
      />
    </header>
  );
}

/** What the mirror is showing: the page's title and URL, and the tab it is, when the session has more than one. */
function PageLine({ view }: { view?: { url?: string; title?: string; tabs: number; tabIndex?: number; streaming: boolean } }) {
  if (!view?.streaming) return null;
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3.5 text-[12px]" data-testid="browser-page-line">
      <AppWindowMac size={13} aria-hidden className="shrink-0 text-text-3" />
      {view.title && <span className="shrink-0 font-medium text-text">{view.title}</span>}
      <span className="min-w-0 truncate font-mono text-[11.5px] text-text-3">{view.url}</span>
      {view.tabs > 1 && view.tabIndex !== undefined && (
        <span className="ml-auto shrink-0 font-mono text-[11px] text-text-4 tabular">
          tab {view.tabIndex + 1}/{view.tabs}
        </span>
      )}
    </div>
  );
}

function NotStreaming({ hasProfile, size }: { hasProfile: boolean; size: 'md' | 'sm' }) {
  return (
    <EmptyState icon={MonitorOff} size={size} title={hasProfile ? 'Nothing to show yet' : 'No agent browser'}>
      {hasProfile
        ? 'This appears as soon as the session opens a page. Chrome starts when Claude first needs one.'
        : 'Give this session a browser profile from the browser chip in the toolbar, and its pages show up here.'}
    </EmptyState>
  );
}

/**
 * The canvas, painted outside React. `createImageBitmap` decodes off the main thread, so a 15 fps mirror never competes with the
 * transcript for a frame; the bitmap is closed after drawing because nothing else holds it.
 */
function Frames({ conversationId }: { conversationId: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let disposed = false;
    // One decode at a time: dropping a frame that arrives mid-decode keeps the picture current instead of queueing it behind stale ones.
    let decoding = false;
    const off = onBrowserFrame(conversationId, (frame) => {
      const canvas = canvasRef.current;
      if (!canvas || decoding || disposed || !frame.data.length) return;
      decoding = true;
      void createImageBitmap(new Blob([frame.data as BlobPart], { type: 'image/jpeg' }))
        .then((bitmap) => {
          if (disposed || !canvasRef.current) {
            bitmap.close();
            return;
          }
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
          }
          canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
          bitmap.close();
        })
        .catch(() => undefined)
        .finally(() => {
          decoding = false;
        });
    });
    return () => {
      disposed = true;
      off();
    };
  }, [conversationId]);

  return (
    <canvas
      ref={canvasRef}
      data-testid="browser-canvas"
      aria-label="The page the agent is on"
      // The frame carries the page's own aspect, so `contain` inside the panel is the whole layout.
      className="max-h-full max-w-full rounded-card border border-border object-contain shadow-sm"
    />
  );
}
