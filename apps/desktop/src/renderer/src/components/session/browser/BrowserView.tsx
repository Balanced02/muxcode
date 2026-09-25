// The in-app browser (MuxCode addition; ARCHITECTURE §5.19a, DESIGN §6.14; TF 5.14): the session's agent Chrome, inside MuxCode, in the
// Browser tab (⌘7) or the right panel's dock (⌘⇧J) — one component, `variant` apart, like TerminalView. The owner and the agent share this
// browser (B1): the page is the real Chrome profile's (its sign-ins are the point), painted from CDP screencast frames and driven by the
// owner's pointer and keys over CDP. An Electron view is not an option: it would be Electron's own Chromium with an empty cookie jar.
//
// This file wires it: watching (reference counted in browserStore, so the tab and the dock can both show one session), the section's
// keys (⌘L, ⌘R, ⌘T, ⌘W, ⌘[ / ⌘] scoped to the focused browser, Esc kept from the rest of the app), the chrome's actions, the empty
// states, the Show window notice and a visible window's background tab. BrowserChrome draws the tabs, toolbar and notice; BrowserSurface
// draws the page and captures its input.

import { AlertCircle, AppWindowMac, MonitorOff } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { viewedTab, type BrowserView as BrowserViewState } from '@shared/browser';
import { registerBrowserSurface, type BrowserCommand, type BrowserSurfaceHandle } from '../../../lib/browserSurfaces';
import { cn } from '../../../lib/cn';
import { useSummary } from '../../../state/projectsStore';
import { useSessionStore } from '../../../state/sessionStore';
import { fallbackView, useBrowserStore, useBrowserView } from '../../../state/browserStore';
import { useUiStore } from '../../../state/uiStore';
import { Button } from '../../ui/Button';
import { Spinner } from '../../ui/Spinner';
import { EmptyState } from '../../ui/Surfaces';
import {
  AddressError, DockHeader, TabStrip, tabTitle, Toolbar, useNarrow, WindowNotice, type BrowserChromeActions,
} from './BrowserChrome';
import { browserCommandFor, isImeKey } from './browserInput';
import { AgentPill, BackgroundTab, CrashedPage } from './BrowserPrompts';
import { BrowserSurface, ONCE_COMMANDS, useSurfaceSize } from './BrowserSurface';

/** Below this section width the Browser tab's Follow Claude shows its icon only (the address bar keeps at least ~300 px). */
const COMPACT_FOLLOW_BELOW = 620;

export interface BrowserViewProps {
  conversationId: string;
  variant: 'dock' | 'tab';
}

/** The session's profile before main's view arrives (so a session with one never flashes "No agent browser"). */
function useConversationProfileId(conversationId: string): string | undefined {
  const fromSession = useSessionStore((s) => s.sessions[conversationId]?.conversation?.browserProfileId);
  const fromSummary = useSummary(conversationId)?.conversation.browserProfileId;
  return fromSession ?? fromSummary;
}

export function BrowserView({ conversationId, variant }: BrowserViewProps) {
  const watch = useBrowserStore((s) => s.watch);
  const unwatch = useBrowserStore((s) => s.unwatch);
  const storedView = useBrowserView(conversationId);
  const conversationProfileId = useConversationProfileId(conversationId);
  const hasProfile = storedView ? !!storedView.profileId : !!conversationProfileId;
  const view: BrowserViewState = storedView ?? { ...fallbackView(conversationId), ...(conversationProfileId ? { profileId: conversationProfileId } : {}) };
  const profileId = view.profileId;
  const profile = useBrowserStore((s) => (profileId ? s.profiles.find((p) => p.id === profileId) : undefined));
  const addressError = useBrowserStore((s) => s.addressErrors[conversationId]);

  const sectionRef = useRef<HTMLElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const sinkRef = useRef<HTMLTextAreaElement>(null);
  const surfaceRef = useRef<BrowserSurfaceHandle | null>(null);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [opening, setOpening] = useState(false);
  const hasProfileRef = useRef(hasProfile);
  hasProfileRef.current = hasProfile;
  const narrow = useNarrow(sectionRef);
  /** The Browser tab in a narrow column (a small window with the right panel open): Follow Claude drops its words. */
  const compactFollow = useNarrow(sectionRef, COMPACT_FOLLOW_BELOW);

  // Mounting starts the screencast and unmounting stops it, so a tab nobody is looking at costs nothing on the Chrome side either. A
  // window hidden or minimised for HIDDEN_RELEASE_MS stops it too (browserStore), and its return starts it again where it was.
  useEffect(() => {
    void watch(conversationId);
    return () => {
      void unwatch(conversationId);
    };
  }, [conversationId, watch, unwatch]);

  // The first size waits for main's view: until it is in, the chrome above the stage (the tab strip) may still be about to appear.
  const size = useSurfaceSize(conversationId, stage, !!storedView);

  const focusAddress = useCallback(() => {
    const input = addressRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, []);
  const focusPage = useCallback(() => {
    // The page may only just have appeared (a tab opened from the empty state): give React the frame to mount it.
    const go = () => sinkRef.current?.focus({ preventScroll: true });
    if (sinkRef.current) go();
    else requestAnimationFrame(go);
  }, []);

  const openTab = useCallback(async (input?: string) => {
    const store = useBrowserStore.getState();
    const none = !viewedTab(store.views[conversationId]);
    if (none) setOpening(true);
    try {
      return await store.openTab(conversationId, input);
    } finally {
      if (none) setOpening(false);
    }
  }, [conversationId]);

  /** A browser command, from a key (the page's or the chrome's) or the native menu's backstop (lib/menuActions.ts). */
  const run = useCallback((command: BrowserCommand) => {
    if (!hasProfileRef.current) return;
    const store = useBrowserStore.getState();
    const tab = viewedTab(store.views[conversationId]);
    const nav = (action: Parameters<typeof store.navigate>[2]) => {
      if (!tab) return;
      store.ownerActed(conversationId, tab.id);
      void store.navigate(conversationId, tab.id, action);
    };
    switch (command) {
      case 'focusAddress':
        return focusAddress();
      case 'reload':
        return nav({ kind: 'reload' });
      case 'hardReload':
        return nav({ kind: 'reload', hard: true });
      case 'back':
        return nav({ kind: 'back' });
      case 'forward':
        return nav({ kind: 'forward' });
      case 'newTab':
        // A new tab focuses the address bar, like any browser's; main has sent the view with it before this reply.
        void openTab().then((t) => t && requestAnimationFrame(focusAddress));
        return;
      case 'closeTab':
        if (tab) void store.closeTab(conversationId, tab.id);
        return;
    }
  }, [conversationId, focusAddress, openTab]);
  const runRef = useRef(run);
  runRef.current = run;

  // The section is a browser surface: the native menu's Close Tab (⌘W) and the Edit menu's clipboard find it by the focus.
  useEffect(() => {
    const el = sectionRef.current;
    if (!el) return;
    const { handle, unregister } = registerBrowserSurface(el, (command) => runRef.current(command));
    surfaceRef.current = handle;
    return () => {
      unregister();
      if (surfaceRef.current === handle) surfaceRef.current = null;
    };
  }, []);

  /**
   * Keys anywhere in the section (bubble phase; the page's own keys are handled and stopped by the surface first). Esc never leaves
   * the section (C15): on a tab chip or a toolbar button it would otherwise reach the permission card's window listener and deny the
   * pending tool, or go Back. The browser's commands run here for the chrome (the address bar, a tab chip, a button).
   */
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const n = e.nativeEvent;
    if (n.defaultPrevented || isImeKey(n)) return;
    const inSection = e.target instanceof Node && !!sectionRef.current?.contains(e.target);
    if (n.key === 'Escape') {
      e.stopPropagation();
      if (inSection && e.target !== sinkRef.current) focusPage();
      return;
    }
    const command = browserCommandFor(n);
    if (!command) return;
    e.preventDefault();
    e.stopPropagation();
    if (n.repeat && ONCE_COMMANDS.has(command)) return;
    surfaceRef.current?.noteRan(command);
    // F6 cycles: from the address bar back to the page.
    if (command === 'focusAddress' && n.key === 'F6' && e.target === addressRef.current) focusPage();
    else run(command);
  };

  const tab = viewedTab(view);
  const actions: BrowserChromeActions = {
    selectTab: (tabId) => void useBrowserStore.getState().selectTab(conversationId, tabId),
    closeTab: (tabId) => void useBrowserStore.getState().closeTab(conversationId, tabId),
    newTab: () => run('newTab'),
    back: () => run('back'),
    forward: () => run('forward'),
    reload: () => run('reload'),
    stop: () => {
      if (tab) void useBrowserStore.getState().navigate(conversationId, tab.id, { kind: 'stop' });
    },
    submitAddress: async (input) => {
      const store = useBrowserStore.getState();
      const current = viewedTab(store.views[conversationId]);
      if (current) {
        store.ownerActed(conversationId, current.id);
        return store.navigate(conversationId, current.id, { kind: 'url', input });
      }
      return !!(await openTab(input));
    },
    setFollow: (follow) => void useBrowserStore.getState().setFollow(conversationId, follow),
    focusPage,
    clearAddressError: () => useBrowserStore.getState().clearAddressError(conversationId),
  };

  const hide = () => useUiStore.getState().setBrowserDockOpen(false);
  const size_ = variant === 'tab' ? 'md' : 'sm';

  const signingIn = view.chrome === 'signing_in';
  const agentTab = view.agentTabId ? view.tabs.find((t) => t.id === view.agentTabId) : undefined;
  const showPill = variant === 'tab' && !view.follow && view.agentActive && !!agentTab && agentTab.id !== view.viewedTabId;
  // The page had the keyboard when it crashed: its input goes with the page, so Reload takes the keyboard (⌘R keeps working).
  const crashFocus = useMemo(() => !!tab?.crashed && !!sinkRef.current && document.activeElement === sinkRef.current, [tab?.id, tab?.crashed]);
  const profileName = profile?.name ?? 'this profile';

  let content;
  if (tab?.crashed) {
    // Chrome's "Aw, Snap!", in our tokens: no frame will come from a crashed page, so its last picture must not pass for the page.
    content = <CrashedPage size={size_} host={tab.url} autoFocus={crashFocus} onReload={() => run('reload')} />;
  } else if (tab) {
    content = (
      <>
        <BrowserSurface
          // A surface's frame sequence is per conversation (C12): another session's page gets a fresh one.
          key={conversationId}
          conversationId={conversationId}
          view={view}
          tab={tab}
          size={size}
          surface={surfaceRef}
          sinkRef={sinkRef}
          onCommand={run}
        />
        {/* A visible window's background tab: Chrome draws none of it (TF 5.14), so neither a stale frame nor nothing passes for it. */}
        {tab.background && <BackgroundTab size={size_} />}
      </>
    );
  } else if (signingIn) {
    content = (
      <EmptyState
        icon={AppWindowMac}
        size={size_}
        title={`“${profileName}” is open for signing in`}
        action={profileId ? (
          <Button size="sm" variant="primary" onClick={() => void useBrowserStore.getState().stop(profileId)} data-testid="browser-done-signing-in">
            Done signing in
          </Button>
        ) : undefined}
      >
        Finish signing in, then click Done signing in.
      </EmptyState>
    );
  } else if (opening || view.chrome === 'starting') {
    content = (
      <div className="flex flex-col items-center gap-2.5 text-[12.5px] text-text-2" data-testid="browser-opening">
        <Spinner size={16} className="text-text-3" />
        Opening Chrome…
      </div>
    );
  } else if (view.chrome === 'error') {
    content = (
      <EmptyState icon={AlertCircle} tone="error" size={size_} title="Chrome couldn't start">
        {view.error && <span className="selectable block font-mono text-[11.5px] break-words text-text-3">{view.error}</span>}
        <span className="mt-1 block">Type an address above to try again.</span>
      </EmptyState>
    );
  } else {
    content = (
      <EmptyState icon={AppWindowMac} size={size_} title="No page open">
        Type an address above to open a page in “{profileName}”. Claude's pages show up here too; you share this browser.
      </EmptyState>
    );
  }

  // One section in every state, so the surface registration and the key handling never lose their element.
  return (
    <section
      ref={sectionRef}
      data-browser-surface=""
      aria-label="Browser"
      onKeyDown={onKeyDown}
      className="flex min-h-0 flex-1 flex-col"
      data-testid={`browser-${variant}`}
    >
      {!hasProfile ? (
        <>
          {variant === 'dock' && <DockHeader conversationId={conversationId} onHide={hide} />}
          <div className="flex min-h-0 flex-1 items-center justify-center bg-surface">
            <EmptyState icon={MonitorOff} size={size_} title="No agent browser">
              Give this session a browser profile from the browser chip in the toolbar, and its pages show up here.
            </EmptyState>
          </div>
        </>
      ) : (
        <>
          {variant === 'dock'
            ? <DockHeader conversationId={conversationId} view={view} actions={actions} onHide={hide} />
            : view.tabs.length > 0 && <TabStrip conversationId={conversationId} view={view} actions={actions} />}
          <Toolbar
            ref={addressRef} view={view} variant={variant} actions={actions} enabled={!signingIn} narrow={narrow}
            compactFollow={variant === 'tab' && compactFollow}
          />
          {addressError && <AddressError message={addressError} />}
          {/* Show window on: what a visible Chrome costs the in-app browser, and one click out of it (DESIGN §6.14). */}
          {profileId && <WindowNotice conversationId={conversationId} profileId={profileId} compact={variant === 'dock'} />}
          {/* The page fills the stage edge to edge under the toolbar, as in any browser (an inset card read as a screenshot). The stage's
              own colour only shows around a page drawn at another size (a narrow surface scaled down, or a resize not yet applied); an
              empty state sits on the page colour, so its icon tile shows. */}
          <div
            ref={setStage}
            className={cn('relative flex min-h-0 flex-1 items-center justify-center overflow-hidden', tab ? 'bg-surface-2' : 'bg-surface')}
            data-testid="browser-stage"
          >
            {content}
            {showPill && agentTab && <AgentPill title={tabTitle(agentTab)} onFollow={() => actions.setFollow(true)} />}
          </div>
        </>
      )}
    </section>
  );
}
