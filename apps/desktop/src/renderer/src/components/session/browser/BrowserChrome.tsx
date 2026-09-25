// The in-app browser's chrome (ARCHITECTURE §5.19a, DESIGN §6.14): the session's tabs (a strip in the Browser tab, a menu in the
// narrow dock), Back / Forward / Reload, the address bar and Follow Claude. ALL of the browser's chrome styling lives in this file, so a
// different direction (pill tabs vs attached tabs) is one file's change; BrowserView wires it, BrowserSurface draws the page.

import {
  AppWindowMac, ArrowLeft, ArrowRight, Asterisk, ChevronDown, Globe, Lock, PanelsTopLeft, Plus, RotateCw, Search, TriangleAlert, X,
  type LucideIcon,
} from 'lucide-react';
import {
  forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode,
  type RefObject,
} from 'react';
import {
  browserActionLabel, browserAddressTarget, type BrowserProfile, type BrowserProfileStatus, type BrowserTab, type BrowserTabSecurity,
  type BrowserView,
} from '@shared/browser';
import { isMock } from '../../../lib/api';
import { cn } from '../../../lib/cn';
import { parseHash } from '../../../lib/router';
import { fadeMaskStyle, useOverflowEdges } from '../../../lib/overflowFade';
import { useBrowserStore, useFavicon } from '../../../state/browserStore';
import { PanelIconButton } from '../../panels/PanelIconButton';
import { BG_TERMINAL_HEADER, TEXT_ICON_MID, TEXT_STRONG_MID } from '../../panels/panelStyles';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../../ui/DropdownMenu';
import { IconButton } from '../../ui/IconButton';
import { Spinner } from '../../ui/Spinner';
import { Tooltip } from '../../ui/Tooltip';

/** What the chrome asks the browser to do. BrowserView implements it against browserStore. */
export interface BrowserChromeActions {
  selectTab(tabId: string): void;
  closeTab(tabId: string): void;
  newTab(): void;
  back(): void;
  forward(): void;
  reload(): void;
  stop(): void;
  /** Enter in the address bar: navigates the viewed tab, or opens a tab when there is none. False when it failed (the error line says why). */
  submitAddress(input: string): Promise<boolean>;
  setFollow(follow: boolean): void;
  /** Gives the keyboard back to the page (after Enter or Esc in the address bar). */
  focusPage(): void;
  clearAddressError(): void;
}

// ---- tab names ------------------------------------------------------------------------------------------------------------------------

/** A tab's URL without the https:// scheme, split so the host can stand out; http:// keeps its scheme (it is not a secure page). */
export function displayUrl(url: string | undefined): { scheme: string; host: string; rest: string } | undefined {
  if (!url || url === 'about:blank') return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { scheme: '', host: url, rest: '' };
    const rest = `${u.pathname === '/' && !u.search && !u.hash ? '' : u.pathname}${u.search}${u.hash}`;
    return { scheme: u.protocol === 'https:' ? '' : 'http://', host: u.host, rest };
  } catch {
    return { scheme: '', host: url, rest: '' };
  }
}

/** The name a tab goes by: its title, else its host, else "New tab". */
export function tabTitle(tab: Pick<BrowserTab, 'title' | 'url'> | undefined): string {
  if (!tab) return 'New tab';
  if (tab.title.trim()) return tab.title.trim();
  return displayUrl(tab.url)?.host || 'New tab';
}

/** What the agent marker says: which tab is Claude's, and what it is doing there right now. */
function agentMarkerLabel(view: BrowserView): string {
  return view.agentActive ? `Claude: ${browserActionLabel(view.agentTool ?? '')}` : "Claude's tab";
}

// ---- small parts ----------------------------------------------------------------------------------------------------------------------

/** A tab's icon: a spinner while it loads, its favicon (a data: URL, CSP img-src allows it), else a neutral globe. */
export function TabIcon({ conversationId, tab, size = 14 }: { conversationId: string; tab: BrowserTab; size?: 12 | 14 }) {
  const favicon = useFavicon(conversationId, tab.id);
  if (tab.loading) return <Spinner size={size - 2} className="text-text-3" />;
  if (favicon) {
    return <img src={favicon} alt="" width={size} height={size} draggable={false} className="shrink-0 rounded-[3px] object-contain" style={{ width: size, height: size }} />;
  }
  return <Globe size={size - 1} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />;
}

/** The Claude marker on the tab the agent works in: primary, pulsing while a browser tool runs (reduced motion keeps it still). */
function AgentMarker({ active, label, size = 11 }: { active: boolean; label: string; size?: number }) {
  return (
    <span role="img" aria-label={label} className="inline-flex shrink-0" data-testid="browser-agent-marker" data-active={active || undefined}>
      <Asterisk size={size} strokeWidth={2.6} aria-hidden className={cn('text-primary light:text-primary-text', active && 'mux-live-pulse')} />
    </span>
  );
}

function PromptDot({ className }: { className?: string }) {
  return <span aria-hidden data-testid="browser-tab-prompt-dot" className={cn('size-1.5 shrink-0 rounded-full bg-warning', className)} />;
}

// ---- the Browser tab's strip --------------------------------------------------------------------------------------------------------

/**
 * Two directions for the strip (owner samples, 9.4): `pill` — floating rounded chips on the chrome band (the build's), and `attached` —
 * Chrome-style tabs whose selected one joins the toolbar below it. The mock build switches with `?browserTabs=attached` so both can be
 * screenshotted; the app always uses TAB_STYLE.
 */
type TabStyle = 'pill' | 'attached';
const TAB_STYLE: TabStyle = 'pill';
const TAB_STYLES: Record<TabStyle, { strip: string; list: string; chip: string; selected: string; idle: string; divider: string }> = {
  pill: {
    strip: 'h-9 items-center gap-1 border-b border-border pr-1.5 pl-2',
    list: 'items-center gap-1',
    chip: 'h-7 rounded-[6px]',
    // Dark: surface and chrome are one colour, so the selected pill is a step lighter (the session toolbar's selected tab); light: white.
    selected: 'bg-surface-3 text-text ring-1 ring-border-soft ring-inset light:bg-surface light:ring-border',
    idle: 'text-text-2 hover:bg-chrome-hover',
    // A hairline between two unselected tabs, as a browser's strip has, so a short title doesn't leave its tab without an edge.
    divider: 'pointer-events-none absolute top-1/2 -right-[2.5px] h-3.5 w-px -translate-y-1/2 bg-border',
  },
  attached: {
    // The strip's bottom line is an inset shadow, so the selected tab (painted over it) joins the toolbar below.
    strip: 'h-9 items-end gap-1 pr-1.5 pl-2 shadow-[inset_0_-1px_0_var(--mux-border)]',
    list: 'items-end gap-0 self-stretch',
    chip: 'h-8 rounded-t-[9px]',
    selected: 'z-[1] border border-b-0 border-border bg-surface text-text',
    idle: 'text-text-2 hover:bg-chrome-hover',
    divider: 'pointer-events-none absolute top-2.5 right-0 h-3.5 w-px bg-border',
  },
};
function tabStyle(): TabStyle {
  if (!isMock || typeof window === 'undefined') return TAB_STYLE;
  return parseHash(window.location.hash).query.browserTabs === 'attached' ? 'attached' : TAB_STYLE;
}

export function TabStrip({ conversationId, view, actions }: { conversationId: string; view: BrowserView; actions: BrowserChromeActions }) {
  const scroller = useRef<HTMLDivElement>(null);
  const edges = useOverflowEdges(scroller, [view.tabs.length]);
  const chips = useRef(new Map<string, HTMLButtonElement>());

  // Keep the viewed tab in sight when it changes (the view followed Claude to a tab off the edge).
  useEffect(() => {
    if (view.viewedTabId) chips.current.get(view.viewedTabId)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [view.viewedTabId]);

  // Roving focus: ←/→ move between the chips, Home/End to the ends; Enter or Space shows the focused one.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const ids = view.tabs.map((t) => t.id);
    const at = ids.findIndex((id) => chips.current.get(id) === document.activeElement);
    if (at < 0) return;
    let next: number | undefined;
    if (e.key === 'ArrowRight') next = Math.min(ids.length - 1, at + 1);
    else if (e.key === 'ArrowLeft') next = Math.max(0, at - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = ids.length - 1;
    if (next === undefined) return;
    e.preventDefault();
    chips.current.get(ids[next]!)?.focus();
  };

  const look = TAB_STYLES[tabStyle()];
  return (
    <div className={cn('flex shrink-0 bg-chrome', look.strip)} data-testid="browser-tab-strip">
      {/* The list only takes the room its tabs need, so + sits right after the last tab (as in Chrome) until the strip is full. */}
      <div
        ref={scroller}
        role="tablist"
        aria-label="Browser tabs"
        onKeyDown={onKeyDown}
        className={cn('scrollbar-none flex min-w-0 shrink overflow-x-auto', look.list)}
        style={fadeMaskStyle(edges)}
      >
        {view.tabs.map((tab, i) => {
          const next = view.tabs[i + 1];
          return (
            <TabChip
              key={tab.id}
              look={look}
              ref={(el) => {
                if (el) chips.current.set(tab.id, el);
                else chips.current.delete(tab.id);
              }}
              conversationId={conversationId}
              tab={tab}
              selected={tab.id === view.viewedTabId}
              divider={!!next && tab.id !== view.viewedTabId && next.id !== view.viewedTabId}
              agent={tab.id === view.agentTabId ? { active: view.agentActive, label: agentMarkerLabel(view) } : undefined}
              onSelect={() => actions.selectTab(tab.id)}
              onClose={() => actions.closeTab(tab.id)}
            />
          );
        })}
      </div>
      <Tooltip content="New tab" shortcut="⌘T">
        <button
          type="button"
          aria-label="New tab"
          data-testid="browser-new-tab"
          onClick={actions.newTab}
          className="inline-flex size-6 shrink-0 items-center justify-center self-center rounded-[6px] text-text-3 transition-colors duration-150 hover:bg-chrome-hover hover:text-text"
        >
          <Plus size={14} strokeWidth={2} aria-hidden />
        </button>
      </Tooltip>
      <span aria-hidden className="flex-1" />
    </div>
  );
}

interface TabChipProps {
  look: (typeof TAB_STYLES)[TabStyle];
  conversationId: string;
  tab: BrowserTab;
  selected: boolean;
  /** A hairline on the right: this tab and the next are both unselected. */
  divider: boolean;
  agent?: { active: boolean; label: string };
  onSelect(): void;
  onClose(): void;
}

const TabChip = forwardRef<HTMLButtonElement, TabChipProps>(function TabChip({ look, conversationId, tab, selected, divider, agent, onSelect, onClose }, ref) {
  const title = tabTitle(tab);
  const url = tab.url && tab.url !== 'about:blank' ? tab.url : undefined;
  const tip = (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="truncate">{title}</span>
      {url && <span className="truncate font-mono text-[11px] font-normal text-text-3">{url}</span>}
      <span className="text-[11px] font-normal text-text-3">
        {tab.openedBy === 'agent' ? 'Opened by Claude' : 'Opened by you'}
        {agent ? ` · ${agent.label}` : ''}
      </span>
    </span>
  );
  // Middle click closes, like any browser's tab strip (mousedown is prevented so it doesn't start an autoscroll).
  const onAux = (e: MouseEvent) => {
    if (e.button !== 1) return;
    e.preventDefault();
    onClose();
  };
  return (
    <div
      className={cn(
        // One width for every tab, shrinking evenly as more open (as Chrome's do): sized by its title instead, a long title was cut at
        // the width of a short one while the strip still had room.
        'group relative flex w-[200px] min-w-[96px] shrink items-center transition-colors duration-150',
        look.chip,
        selected ? look.selected : look.idle,
      )}
      data-testid="browser-tab-chip"
      data-tab-id={tab.id}
      data-selected={selected || undefined}
    >
      <Tooltip content={tip} side="bottom" align="start">
        <button
          ref={ref}
          type="button"
          role="tab"
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          onClick={onSelect}
          onMouseDown={(e) => e.button === 1 && e.preventDefault()}
          onAuxClick={onAux}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[inherit] pr-6 pl-2 text-left"
        >
          <TabIcon conversationId={conversationId} tab={tab} />
          <span className={cn('min-w-0 flex-1 truncate text-[12px] font-medium', !selected && 'text-text-2')}>{title}</span>
          {agent && <AgentMarker active={agent.active} label={agent.label} />}
          {tab.prompt && <PromptDot />}
        </button>
      </Tooltip>
      <button
        type="button"
        aria-label="Close tab"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        className={cn(
          'absolute right-1 inline-flex size-4 items-center justify-center rounded-[4px] text-text-3 transition-opacity duration-150',
          'hover:bg-surface-3 hover:text-text focus-visible:opacity-100',
          selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
        )}
        data-testid="browser-tab-close"
      >
        <X size={11} strokeWidth={2.2} aria-hidden />
      </button>
      {divider && <span aria-hidden className={cn(look.divider, 'transition-opacity duration-150 group-hover:opacity-0')} />}
    </div>
  );
});

// ---- the dock's header (its tabs as a menu) -------------------------------------------------------------------------------------------

export function DockHeader({ conversationId, view, actions, onHide }: {
  conversationId: string; view?: BrowserView; actions?: BrowserChromeActions; onHide(): void;
}) {
  return (
    <header className={cn('flex h-8 shrink-0 items-center gap-1.5 border-b border-border-soft pr-1.5 pl-2.5', BG_TERMINAL_HEADER)} data-testid="browser-dock-header">
      <AppWindowMac size={13} strokeWidth={2} aria-hidden className={cn('shrink-0', TEXT_ICON_MID)} />
      {view && actions ? (
        <>
          <DockTabsMenu conversationId={conversationId} view={view} actions={actions} />
          <FollowIconButton view={view} actions={actions} />
          <PanelIconButton icon={Plus} label="New tab" shortcut="⌘T" onClick={actions.newTab} data-testid="browser-new-tab" />
        </>
      ) : (
        <span className={cn('min-w-0 flex-1 text-[11.5px] font-semibold', TEXT_STRONG_MID)}>Browser</span>
      )}
      <PanelIconButton icon={ChevronDown} label="Hide browser" shortcut="⌘⇧J" onClick={onHide} />
    </header>
  );
}

function DockTabsMenu({ conversationId, view, actions }: { conversationId: string; view: BrowserView; actions: BrowserChromeActions }) {
  const viewed = view.tabs.find((t) => t.id === view.viewedTabId);
  const count = view.tabs.length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Browser tabs: ${viewed ? tabTitle(viewed) : 'none open'}${count > 1 ? `, ${count} tabs` : ''}`}
          data-testid="browser-tabs-menu"
          className="flex h-[22px] min-w-0 flex-1 items-center gap-1.5 rounded-[5px] px-1.5 text-left transition-colors duration-150 hover:bg-surface-3 data-[state=open]:bg-surface-3"
        >
          {viewed && <TabIcon conversationId={conversationId} tab={viewed} size={12} />}
          <span className={cn('min-w-0 truncate text-[11.5px] font-semibold', TEXT_STRONG_MID)}>{viewed ? tabTitle(viewed) : 'Browser'}</span>
          {viewed && viewed.id === view.agentTabId && <AgentMarker active={view.agentActive} label={agentMarkerLabel(view)} size={10} />}
          {/* The session's tab count reads as the toolbar chip's badge does, so it isn't mistaken for part of the title. */}
          {count > 1 && (
            <span aria-hidden className="inline-flex h-4 shrink-0 items-center gap-0.5 rounded-[4px] bg-surface-3 px-1 text-text-3">
              <PanelsTopLeft size={10} strokeWidth={2} />
              <span className="font-mono text-[10px] leading-none tabular">{count}</span>
            </span>
          )}
          {/* The chevron stays with the title it opens; the dock's own Hide chevron is at the far end. */}
          <ChevronDown size={11} aria-hidden className="shrink-0 text-text-4" />
          <span className="flex-1" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[280px] max-w-[calc(100vw-24px)]" data-testid="browser-tabs-menu-content">
        {view.tabs.map((tab) => (
          <DropdownMenuItem
            key={tab.id}
            onSelect={() => actions.selectTab(tab.id)}
            checked={tab.id === view.viewedTabId}
            leading={<TabIcon conversationId={conversationId} tab={tab} />}
            data-tab-id={tab.id}
            className="group pr-1.5"
            meta={(
              <span className="flex items-center gap-1.5">
                {tab.id === view.agentTabId && <AgentMarker active={view.agentActive} label={agentMarkerLabel(view)} />}
                {tab.prompt && <PromptDot />}
                <span
                  role="button"
                  tabIndex={-1}
                  aria-label={`Close ${tabTitle(tab)}`}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                  }}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    actions.closeTab(tab.id);
                  }}
                  className="inline-flex size-4 items-center justify-center rounded-[4px] text-text-3 opacity-0 group-hover:opacity-100 group-data-[highlighted]:opacity-100 hover:bg-surface-3 hover:text-text"
                >
                  <X size={11} strokeWidth={2.2} aria-hidden />
                </span>
              </span>
            )}
          >
            {tabTitle(tab)}
          </DropdownMenuItem>
        ))}
        {view.tabs.length > 0 && <DropdownMenuSeparator />}
        <DropdownMenuItem icon={Plus} shortcut="⌘T" onSelect={actions.newTab}>New tab</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ---- Follow Claude -------------------------------------------------------------------------------------------------------------------

/** Follow's three looks: following; not following (a pulsing dot when Claude works in another tab); nothing to follow yet. */
function followState(view: BrowserView): { disabled: boolean; elsewhere: boolean } {
  return {
    disabled: !view.agentTabId && !view.agentActive,
    elsewhere: !view.follow && view.agentActive && !!view.agentTabId && view.agentTabId !== view.viewedTabId,
  };
}

const FOLLOW_TIP = 'The view jumps to the tab Claude works in. Using the page stops following.';
const NOTHING_TO_FOLLOW = "Claude hasn't opened a tab yet";

/**
 * The Browser tab's Follow control. `compact` (a narrow column) drops the words so the address bar keeps its room; the name stays in
 * aria-label and the tooltip. With nothing to follow yet it is neutral whatever the setting: a lit "Following Claude" that can't be
 * pressed reads as a stuck badge.
 */
export function FollowButton({ view, actions, compact = false }: { view: BrowserView; actions: BrowserChromeActions; compact?: boolean }) {
  const { disabled, elsewhere } = followState(view);
  const lit = view.follow && !disabled;
  const name = lit ? 'Following Claude' : 'Follow Claude';
  const button = (
    <button
      type="button"
      aria-pressed={view.follow}
      aria-label={compact ? name : undefined}
      disabled={disabled}
      onClick={() => actions.setFollow(!view.follow)}
      data-testid="browser-follow"
      className={cn(
        'relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-control text-[12px] font-semibold whitespace-nowrap transition-colors duration-150',
        compact ? 'w-7 justify-center' : 'px-2.5',
        'disabled:pointer-events-none disabled:opacity-50',
        lit ? 'bg-primary-soft text-primary-text' : 'text-text-2 hover:bg-surface-2 hover:text-text',
      )}
    >
      <Asterisk size={compact ? 14 : 12} strokeWidth={2.4} aria-hidden className={lit ? 'text-primary-text' : 'text-text-3'} />
      {!compact && name}
      {elsewhere && (
        <span
          aria-hidden
          data-testid="browser-follow-dot"
          className={cn('mux-live-pulse size-1.5 rounded-full bg-primary', compact && 'absolute top-1 right-1')}
        />
      )}
    </button>
  );
  return (
    <Tooltip content={disabled ? NOTHING_TO_FOLLOW : compact ? `${name}. ${FOLLOW_TIP}` : FOLLOW_TIP}>
      {/* A disabled button gets no pointer events, so the tooltip hangs on a wrapper. */}
      {disabled ? <span className="inline-flex">{button}</span> : button}
    </Tooltip>
  );
}

function FollowIconButton({ view, actions }: { view: BrowserView; actions: BrowserChromeActions }) {
  const { disabled, elsewhere } = followState(view);
  return (
    <span className="relative inline-flex">
      <PanelIconButton
        icon={Asterisk}
        label={disabled ? NOTHING_TO_FOLLOW : view.follow ? 'Following Claude' : 'Follow Claude'}
        active={view.follow && !disabled}
        disabled={disabled}
        // Lit like the Browser tab's "Following Claude", so the toggle doesn't read as a second Claude marker beside the tab's.
        className={view.follow && !disabled ? 'bg-primary-soft hover:bg-primary-soft' : undefined}
        onClick={() => actions.setFollow(!view.follow)}
        data-testid="browser-follow"
      />
      {elsewhere && <span aria-hidden data-testid="browser-follow-dot" className="mux-live-pulse pointer-events-none absolute top-[3px] right-[3px] size-1.5 rounded-full bg-primary" />}
    </span>
  );
}

// ---- toolbar ------------------------------------------------------------------------------------------------------------------------

export interface ToolbarProps {
  view: BrowserView;
  variant: 'tab' | 'dock';
  actions: BrowserChromeActions;
  /** False while the profile is open for signing in: there is no page to drive. */
  enabled: boolean;
  /** The dock narrower than 300 px drops Forward. */
  narrow?: boolean;
  /** The Browser tab in a narrow column: Follow Claude shows its icon only, so the address bar keeps its room. */
  compactFollow?: boolean;
}

export const Toolbar = forwardRef<HTMLInputElement, ToolbarProps>(function Toolbar({ view, variant, actions, enabled, narrow, compactFollow }, addressRef) {
  const tab = view.tabs.find((t) => t.id === view.viewedTabId);
  const dock = variant === 'dock';
  // A plain function, not a component: an inner component type would be new on every render and remount the buttons (losing focus).
  const nav = (icon: LucideIcon, label: string, shortcut: string | undefined, onClick: () => void, disabled: boolean, testId: string) => dock
    ? <PanelIconButton key={testId} icon={icon} label={label} shortcut={shortcut} onClick={onClick} disabled={disabled} data-testid={testId} />
    : <IconButton key={testId} icon={icon} label={label} shortcut={shortcut} onClick={onClick} disabled={disabled} data-testid={testId} />;
  return (
    <div
      className={cn(
        'flex shrink-0 items-center bg-surface',
        dock ? 'h-[30px] gap-0.5 border-b border-border-soft px-1.5' : 'h-10 gap-1 border-b border-border px-2',
      )}
      data-testid="browser-toolbar"
    >
      {nav(ArrowLeft, 'Back', '⌘[', actions.back, !enabled || !tab?.canGoBack, 'browser-back')}
      {!(dock && narrow) && nav(ArrowRight, 'Forward', '⌘]', actions.forward, !enabled || !tab?.canGoForward, 'browser-forward')}
      {tab?.loading
        ? nav(X, 'Stop', undefined, actions.stop, !enabled, 'browser-reload')
        : nav(RotateCw, 'Reload', '⌘R', actions.reload, !enabled || !tab, 'browser-reload')}
      <AddressBar
        ref={addressRef} url={tab?.url} tabId={tab?.id} loading={tab?.loading} security={tab?.security} variant={variant} actions={actions}
        disabled={!enabled}
      />
      {!dock && <FollowButton view={view} actions={actions} compact={compactFollow} />}
    </div>
  );
});

// ---- address bar --------------------------------------------------------------------------------------------------------------------

interface AddressBarProps {
  url?: string;
  tabId?: string;
  /** The viewed tab is loading: an address the owner submitted stays in the bar until its load ends. */
  loading?: boolean;
  /** Chrome's verdict on the viewed page (BrowserTab.security). */
  security?: BrowserTabSecurity;
  variant: 'tab' | 'dock';
  actions: BrowserChromeActions;
  disabled: boolean;
}

/** How long a submitted address stays in the bar when its tab never starts loading (the page's "Leave site?" answered Stay, a download). */
export const ADDRESS_PENDING_START_MS = 5_000;

/** An address the owner submitted, shown while it loads: for the tab and URL of `key`, or (`newTab`) the tab it is about to open. */
interface PendingAddress { key: string; text: string; started: boolean; newTab: boolean }

/**
 * Whether the viewed page gets "Not secure" instead of the lock: Chrome's own verdict, never the URL — a certificate error ('broken')
 * keeps its https URL, and an https page Chrome judges insecure is not one to put a lock on. Plain http keeps its scheme and globe (the
 * scheme says it).
 */
export function notSecure(url: string | undefined, security: BrowserTabSecurity | undefined): boolean {
  if (!url || url === 'about:blank') return false;
  return security === 'broken' || (security === 'insecure' && url.startsWith('https://'));
}

/**
 * The address bar. Unfocused it shows the viewed tab's URL without the https:// scheme (the host in text, the rest quieter); focused, the
 * whole URL, selected. The lead is Chrome's verdict: a lock for a secure https page, "Not secure" (warning) for a broken or insecure one.
 * What the owner typed is kept until the viewed tab or its URL changes. Enter opens it (browserAddressTarget decides URL or Google
 * search, in main), and what was submitted stays in the bar while it loads — as a browser keeps the pending URL — until the tab's URL
 * changes, or its load ends (or fails). Esc puts the tab's URL back; both hand the keyboard back to the page.
 */
export const AddressBar = forwardRef<HTMLInputElement, AddressBarProps>(function AddressBar({ url, tabId, loading = false, security, variant, actions, disabled }, ref) {
  const shown = url && url !== 'about:blank' ? url : '';
  const key = `${tabId ?? ''}|${shown}`;
  const [edit, setEdit] = useState<{ key: string; text: string }>();
  const [pending, setPending] = useState<PendingAddress>();
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  /** A click that focuses the field selects all of it (as a browser's address bar does); its mouseup must not put a caret there instead. */
  const clickFocus = useRef(false);
  const draft = edit?.key === key ? edit.text : undefined;
  const submitted = pending?.key === key ? pending.text : undefined;
  const value = draft ?? submitted ?? shown;
  const dock = variant === 'dock';

  // The submitted address gives way to the tab's own once the URL changes (another tab viewed, or the load committed), or once its load
  // ends after it started (a failure, a 204). From the empty state it goes with the tab it opens, while that tab has no URL yet. Run for
  // the pending address itself too: the view may have moved on while the submit was in flight.
  useEffect(() => {
    if (!pending) return;
    let next: PendingAddress | undefined = pending;
    if (pending.key !== key) next = pending.newTab && tabId && !shown ? { ...pending, key, newTab: false } : undefined;
    if (next && next.key === key) {
      if (loading && !next.started) next = { ...next, started: true };
      else if (!loading && next.started) next = undefined;
    }
    if (next !== pending) setPending(next);
  }, [pending, key, loading, tabId, shown]);
  // A navigation that never starts loading must not leave its address there for good.
  useEffect(() => {
    if (!pending || pending.started) return;
    const timer = setTimeout(() => setPending((p) => (p === pending ? undefined : p)), ADDRESS_PENDING_START_MS);
    return () => clearTimeout(timer);
  }, [pending]);

  const typed = draft ?? submitted;
  const target = typed !== undefined ? browserAddressTarget(typed) : undefined;
  const warn = typed === undefined && notSecure(shown, security);
  const secure = typed === undefined && !warn && shown.startsWith('https://');
  const LeadIcon = target?.search ? Search : secure ? Lock : Globe;
  const parts = !focused && typed === undefined ? displayUrl(shown) : undefined;
  const iconSize = dock ? 11 : 12;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input = value.trim();
    if (!input || busy) return;
    setBusy(true);
    try {
      if (await actions.submitAddress(input)) {
        setEdit(undefined);
        // Where the tab already is has nothing new to show (it just loads again).
        if (browserAddressTarget(input)?.url !== shown) setPending({ key, text: input, started: false, newTab: !tabId });
        actions.focusPage();
      }
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
    // Esc belongs to the address bar: it must never reach a permission card's window listener (it would deny the tool) or R3's Back.
    e.preventDefault();
    e.stopPropagation();
    setEdit(undefined);
    setPending(undefined);
    actions.focusPage();
  };

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className={cn(
        'relative flex min-w-0 flex-1 items-center border transition-colors duration-150',
        dock ? 'h-[22px] gap-1 rounded-[5px] px-1.5' : 'h-7 gap-1.5 rounded-[8px] px-2.5',
        'border-transparent bg-surface-2 light:border-input-border light:bg-surface light:hover:border-text-3',
        'focus-within:border-primary light:focus-within:border-primary light:focus-within:hover:border-primary',
        disabled && 'opacity-50',
      )}
      data-testid="browser-address-form"
    >
      {warn ? (
        // Chrome's "Not secure" chip, in the warning colour; the dock keeps the icon (its name stays for a screen reader and the tooltip).
        <span className="flex shrink-0 items-center gap-1.5 text-warning-text" data-testid="browser-address-not-secure" title="Not secure">
          <TriangleAlert size={iconSize} strokeWidth={2.2} aria-hidden className="shrink-0 text-warning" />
          <span className={cn('text-[11.5px] font-medium', dock && 'sr-only')}>Not secure</span>
          {!dock && <span aria-hidden className="h-3.5 w-px bg-border" />}
        </span>
      ) : (
        <LeadIcon size={iconSize} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" data-testid={secure ? 'browser-address-lock' : undefined} />
      )}
      <div className="relative min-w-0 flex-1">
        <input
          ref={ref}
          type="text"
          value={value}
          disabled={disabled}
          aria-label="Address"
          placeholder="Search Google or type a URL"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          data-testid="browser-address"
          data-pending={submitted !== undefined || undefined}
          onChange={(e) => {
            setEdit({ key, text: e.target.value });
            actions.clearAddressError();
          }}
          onMouseDown={(e) => {
            clickFocus.current = document.activeElement !== e.currentTarget;
          }}
          onMouseUp={(e) => {
            if (!clickFocus.current) return;
            clickFocus.current = false;
            e.preventDefault();
          }}
          onFocus={(e) => {
            setFocused(true);
            e.currentTarget.select();
          }}
          onBlur={() => setFocused(false)}
          onKeyDown={onKeyDown}
          className={cn(
            'w-full min-w-0 bg-transparent font-mono text-text outline-none placeholder:font-sans placeholder:text-text-4',
            dock ? 'text-[11px]' : 'text-[12px]',
            parts && 'text-transparent',
          )}
        />
        {parts && (
          <span aria-hidden className={cn('pointer-events-none absolute inset-0 flex items-center truncate font-mono whitespace-pre', dock ? 'text-[11px]' : 'text-[12px]')}>
            {parts.scheme && <span className="text-text-3">{parts.scheme}</span>}
            <span className="text-text">{parts.host}</span>
            <span className="truncate text-text-3">{parts.rest}</span>
          </span>
        )}
      </div>
      {busy && <Spinner size={dock ? 10 : 12} className="text-text-3" />}
    </form>
  );
});

/** The address bar's failure ("Only web pages (http and https) can be opened here."), until the owner edits the address. */
export function AddressError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="selectable flex h-7 shrink-0 items-center truncate border-b border-border-soft bg-surface px-3 text-[11.5px] text-error-text"
      data-testid="browser-address-error"
    >
      {message}
    </div>
  );
}

// ---- the Show window notice (DESIGN §6.14; ARCHITECTURE §5.19a; TF 5.14) -----------------------------------------------------------

/**
 * What the in-app browser cannot promise for a visible Chrome, measured on Chrome 153 (TF 5.14 [E]): a page's JS dialog raised by the
 * owner's click brought Chrome to the front, and a background tab of a visible window sends no frame at all.
 */
export const WINDOW_NOTICE_TEXT =
  'This profile runs Chrome in a visible window: its dialogs can bring Chrome to the front, and only the tab in front shows here.';
export const WINDOW_NEXT_START_TEXT = 'Hidden from the next start: this Chrome keeps its window until it restarts.';
export const WINDOW_NEXT_START_BUSY_TEXT =
  'Hidden from the next start: a browser tool is running, so this Chrome keeps its window until it next starts.';

/**
 * - 'visible': the profile has Show window on (or its Run hidden is on its way).
 * - 'next-start' / 'next-start-busy': Show window is off, but the Chrome running now was started with a window — it was turned off while
 *   a browser tool ran, so main left that Chrome alone (handlers updateProfile). '-busy' while a tool still runs on the profile: closing
 *   Chrome now would cut it off, so there is no Restart then.
 */
export type WindowNoticeMode = 'visible' | 'next-start' | 'next-start-busy';

/** Which Show window notice a session with this profile gets, if any. */
export function windowNoticeMode(
  profile: BrowserProfile | undefined, status: BrowserProfileStatus | undefined, hiding = false,
): WindowNoticeMode | undefined {
  if (!profile) return undefined;
  if (profile.showWindow || hiding) return 'visible';
  if (status?.state === 'running' && status.windowVisible !== undefined) return status.agentActive ? 'next-start-busy' : 'next-start';
  return undefined;
}

/** What Run hidden will do, said before the click: whether Chrome restarts now (and its tabs close) or at its next start. */
export function runHiddenHint(status: BrowserProfileStatus | undefined): string {
  if (status?.state !== 'running') return 'Show window goes off: Chrome starts without a window from now on.';
  // Show window went on while a tool ran, so this Chrome kept running headless: it is already what Run hidden asks for (main leaves it).
  if (status.windowVisible === undefined) return 'Show window goes off. This Chrome already runs without a window, so it stays open.';
  if (status.agentActive) return 'Show window goes off. A browser tool is running, so Chrome keeps its window until it next starts.';
  return 'Show window goes off. Chrome restarts without a window, and its open tabs close.';
}

/** Run hidden / Restart Chrome now: a warning-toned text button; `compact` runs on inline at the end of the dock's sentence. */
const NoticeButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean; compact?: boolean; children: ReactNode }>(
  function NoticeButton({ loading, compact, disabled, children, className, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5 rounded-[5px] text-[11.5px] font-semibold whitespace-nowrap text-warning-text',
          'transition-colors duration-150 hover:bg-[color-mix(in_srgb,var(--mux-warning)_14%,transparent)] disabled:pointer-events-none',
          compact ? '-my-px h-[19px] px-1 align-bottom' : 'h-[22px] px-2',
          loading && 'opacity-85',
          className,
        )}
        {...rest}
      >
        {loading && <Spinner size={11} />}
        {children}
      </button>
    );
  },
);

/**
 * A slim notice above the page for a session whose agent profile shows its Chrome window (DESIGN §6.14): the in-app browser is designed
 * for a headless Chrome, and a visible one breaks two of its promises (WINDOW_NOTICE_TEXT). "Run hidden" turns Show window off in one
 * click; when main had to leave the running Chrome with its window (a browser tool was running), the notice says so and, once no tool runs,
 * offers to close that Chrome now. The × hides it for this session until MuxCode quits. Never anything that activates a window. In the
 * narrow dock (`compact`) the action runs on at the end of the sentence, so the text keeps the row's whole width (two lines, not four).
 */
export function WindowNotice({ conversationId, profileId, compact = false }: { conversationId: string; profileId: string; compact?: boolean }) {
  const profile = useBrowserStore((s) => s.profiles.find((p) => p.id === profileId));
  const status = useBrowserStore((s) => s.statuses[profileId]);
  const hiding = useBrowserStore((s) => !!s.hidingWindow[profileId]);
  const dismissed = useBrowserStore((s) => !!s.windowNoticeDismissed[conversationId]);
  const [restarting, setRestarting] = useState(false);
  const mode = windowNoticeMode(profile, status, hiding);
  if (!mode || dismissed) return null;

  let text: string;
  let action: ReactNode = null;
  if (mode === 'visible') {
    text = WINDOW_NOTICE_TEXT;
    action = (
      <Tooltip content={runHiddenHint(status)}>
        <NoticeButton
          compact={compact}
          loading={hiding}
          onClick={() => void useBrowserStore.getState().runHidden(profileId)}
          data-testid="browser-run-hidden"
        >
          Run hidden
        </NoticeButton>
      </Tooltip>
    );
  } else if (mode === 'next-start') {
    text = WINDOW_NEXT_START_TEXT;
    action = (
      <Tooltip content="Closes this Chrome and its tabs now. It starts again without a window when a page is next opened.">
        <NoticeButton
          compact={compact}
          loading={restarting}
          onClick={async () => {
            setRestarting(true);
            await useBrowserStore.getState().stop(profileId);   // browserStore shows its own error notice
            setRestarting(false);
          }}
          data-testid="browser-restart-hidden"
        >
          Restart Chrome now
        </NoticeButton>
      </Tooltip>
    );
  } else {
    text = WINDOW_NEXT_START_BUSY_TEXT;
  }

  const dismiss = (
    <IconButton
      icon={X}
      size="xs"
      label="Dismiss for this session"
      className="hover:bg-[color-mix(in_srgb,var(--mux-warning)_14%,transparent)]"
      onClick={() => useBrowserStore.getState().dismissWindowNotice(conversationId)}
      data-testid="browser-window-notice-dismiss"
    />
  );
  return (
    <div
      role="note"
      aria-label="Chrome window"
      className={cn(
        'flex shrink-0 gap-x-2 border-b border-warning-border bg-warning-soft py-1 pr-1',
        compact ? 'items-start pl-2.5' : 'flex-wrap items-center gap-y-0.5 pl-3',
      )}
      data-testid="browser-window-notice"
      data-mode={mode}
    >
      <AppWindowMac size={13} strokeWidth={2} aria-hidden className="mt-[4px] shrink-0 self-start text-warning" />
      {compact ? (
        <>
          <p className="min-w-0 flex-1 py-0.5 text-[11.5px] leading-[17px] text-text-2">
            {text}
            {action && <> {action}</>}
          </p>
          {dismiss}
        </>
      ) : (
        <>
          <p className="min-w-[160px] flex-1 py-0.5 text-[11.5px] leading-[17px] text-text-2">{text}</p>
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            {action}
            {dismiss}
          </div>
        </>
      )}
    </div>
  );
}

/** Keeps a dock's Forward button out of a column narrower than 300 px. */
export function useNarrow(ref: RefObject<HTMLElement | null>, below = 300): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry?.contentRect.width ?? el.clientWidth;
      setNarrow((prev) => (prev === w < below ? prev : w < below));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, below]);
  return narrow;
}
