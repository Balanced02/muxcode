// Toolbar Browser chip (DESIGN §5 toolbar, §6.13, §6.14; ARCHITECTURE §5.19; docs/technical-findings.md TF 5.13, TF 5.14): the two ways a
// session uses Chrome, in one chip. The agent browser: the Chrome profile MuxCode made for agents that the session drives through its own
// `muxcode-browser` server; the popover picks the profile (or none), says what its Chrome is doing, lists the sites allowed this session,
// opens the profile to sign in to sites (again while signing in, to bring back a closed window), ends signing in and closes its Chrome,
// and opens the session's Browser tab (⌘7). B9: the chip itself shows the session's own open tabs (a count badge), lights up while Claude
// is using the browser, and dots when a page waits for the owner — from `browser.activity`, whether or not the browser is watched.
// Claude in Chrome: whether the session lets Claude use Chrome through the extension and, once its process runs, whether a browser signed in
// to the session's claude.ai account is connected; the popover turns it on or off (a running process restarts, now or when its task
// finishes), checks the connection again, lists the connected browsers (pick the one to use when there are several) and says how to connect
// one.

import { AppWindowMac, ChevronDown, Eye, EyeOff, ExternalLink, LogIn, PanelsTopLeft, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { browserActionLabel, siteOf, type BrowserProfile, type BrowserProfileStatus } from '@shared/browser';
import type { Account, AgentBrowserSessionState, ChromeBrowser, ChromeSessionState } from '@shared/models';
import { CHROME_EXTENSION_URL } from '@shared/chrome';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../state/appStore';
import { statusOf, useBrowserPresence, useBrowserStore, type BrowserPresence } from '../../state/browserStore';
import { useUiStore } from '../../state/uiStore';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '../ui/Popover';
import { Select, type SelectOption } from '../ui/Select';
import { Spinner } from '../ui/Spinner';

export interface BrowserIndicatorProps {
  conversationId: string;
  /** Conversation.chrome === true: the session's Claude in Chrome choice. */
  chromeEnabled: boolean;
  /** LiveSessionState.chrome: the running process (absent without one, or when it runs without Chrome). */
  chrome?: ChromeSessionState;
  /** Conversation.browserProfileId: the agent browser profile the session drives. */
  browserProfileId?: string;
  /** LiveSessionState.browser: the running process's agent browser (absent without a profile). */
  browser?: AgentBrowserSessionState;
  /** A process runs for the session (its phase is not closed). */
  running: boolean;
  account?: Account;
}

/** A check older than this is repeated when the popover opens. */
const STALE_CHECK_MS = 60_000;
/** The profile select's value for "None" (profile ids are `bprof-…`). */
const NO_PROFILE = '__none__';

type Tone = 'off' | 'idle' | 'checking' | 'ok' | 'warn' | 'error';

const DOT: Record<Exclude<Tone, 'checking'>, string> = {
  off: '', idle: 'bg-text-4', ok: 'bg-success', warn: 'bg-warning', error: 'bg-error',
};

function chromeTone(enabled: boolean, chrome: ChromeSessionState | undefined, running: boolean): Tone {
  if (!enabled) return chrome?.launched ? 'warn' : 'off';        // off, but the running process still has it (pending restart)
  if (!running || !chrome?.launched) return chrome?.pending ? 'warn' : 'idle';
  switch (chrome.status) {
    case 'checking': return 'checking';
    case 'connected': return 'ok';
    case 'not_connected': return 'warn';
    case 'unavailable': return 'error';
    default: return 'idle';
  }
}

function chromeLabel(enabled: boolean, chrome: ChromeSessionState | undefined, running: boolean): string {
  if (!enabled) return chrome?.launched ? 'Claude in Chrome: turning off' : 'Claude in Chrome: off';
  if (chrome?.pending || (running && !chrome?.launched)) return 'Claude in Chrome: turning on';
  if (!running) return 'Claude in Chrome: on, connects when the session starts';
  switch (chrome?.status) {
    case 'checking': return 'Claude in Chrome: checking';
    case 'connected': return 'Claude in Chrome: connected';
    case 'not_connected': return 'Claude in Chrome: no browser connected';
    case 'unavailable': return "Claude in Chrome: isn't available";
    default: return 'Claude in Chrome: on';
  }
}

const tabCount = (n: number) => `${n} ${n === 1 ? 'tab' : 'tabs'}`;

/**
 * The agent browser's state for a session with a profile: waiting for a process, or for a restart that declares `muxcode-browser` (its tools
 * are fixed at start, TF 5.14), else what the profile's Chrome is doing (another session may have it open). While it is open, the count is
 * the SESSION's own tabs (B9: `browser.activity`), not the profile's `status.tabs`, which counts other sessions' tabs too.
 */
function agentState(status: BrowserProfileStatus, browser: AgentBrowserSessionState | undefined, running: boolean, sessionTabs: number): {
  tone: Exclude<Tone, 'off'>; aria: string; text: string;
} {
  if (status.state === 'running' && sessionTabs > 0) {
    // The owner's own tabs keep a Chrome open for the session even before its process connects (B7).
    return { tone: 'ok', aria: `${tabCount(sessionTabs)} open`, text: `Chrome is open · ${tabCount(sessionTabs)} in this session` };
  }
  if (!running) return { tone: 'idle', aria: 'connects when the session starts', text: 'Connects when the session starts.' };
  if (!browser?.connected) return { tone: 'idle', aria: 'connects when the session restarts', text: 'Connects when the session restarts.' };
  switch (status.state) {
    case 'running': return { tone: 'ok', aria: 'open', text: 'Chrome is open' };
    case 'starting': return { tone: 'checking', aria: 'opening', text: 'Opening Chrome…' };
    case 'signing_in': return { tone: 'warn', aria: 'open for signing in', text: "Open for signing in. Click Done signing in when you've finished." };
    case 'error': return { tone: 'error', aria: 'error', text: status.error || "Chrome couldn't start." };
    default: return { tone: 'idle', aria: 'not open', text: 'Chrome opens when Claude needs a page.' };
  }
}

function StatusDot({ tone, className }: { tone: Exclude<Tone, 'off'>; className?: string }) {
  return tone === 'checking'
    ? <Spinner size={10} className={className} />
    : <span aria-hidden className={cn('size-[7px] shrink-0 rounded-full', DOT[tone], className)} />;
}

function ProfileDot({ color }: { color: string }) {
  return <span aria-hidden className="size-[7px] shrink-0 rounded-full" style={{ backgroundColor: color }} />;
}

export function BrowserIndicator({ conversationId, chromeEnabled, chrome, browserProfileId, browser, running, account }: BrowserIndicatorProps) {
  const pushNotice = useAppStore((s) => s.pushNotice);
  const profiles = useBrowserStore((s) => s.profiles);
  const statuses = useBrowserStore((s) => s.statuses);
  const [chromeOptimistic, setChromeOptimistic] = useState<boolean>();
  const [chromeBusy, setChromeBusy] = useState<'toggle' | 'check' | string>();
  /** The picked profile until the conversation reports it: an id, null for none, undefined when nothing is pending. */
  const [profileOptimistic, setProfileOptimistic] = useState<string | null>();
  const lastAuto = useRef(0);

  const shownChrome = chromeOptimistic ?? chromeEnabled;
  // An agent profile supersedes Claude in Chrome (§5.19, SessionManager `claudeInChromeFor`): the stored choice is kept, not launched.
  const superseded = !!browserProfileId;
  const shownProfileId = profileOptimistic === undefined ? browserProfileId : profileOptimistic ?? undefined;
  const profile = shownProfileId ? profiles.find((p) => p.id === shownProfileId) : undefined;
  const profileStatus = profile ? statusOf(statuses, profile.id) : undefined;
  const presence = useBrowserPresence(conversationId);
  // B9 belongs to the session's agent browser: nothing of it shows without a profile, and tabs only while its Chrome runs.
  const open = profileStatus?.state === 'running';
  const tabs = profile && open ? presence.tabs : 0;
  const live = !!profile && open && presence.live;
  const waiting = !!profile && open && presence.waiting;
  const agent = profile && profileStatus ? agentState(profileStatus, browser, running, tabs) : undefined;

  const tone: Tone = agent ? agent.tone : chromeTone(shownChrome, chrome, running);
  const agentPart = profile && agent
    ? `Agent browser: ${profile.name}, ${agent.aria}${live ? ', Claude is using it' : ''}${waiting ? ', a page is waiting for you' : ''}`
    : 'Agent browser: off';
  const label = `${agentPart}. ${chromeLabel(shownChrome, chrome, running)}`;
  const text = profile ? profile.name : shownChrome ? 'Chrome' : 'Browser';

  useEffect(() => {
    if (chromeOptimistic !== undefined && chromeOptimistic === chromeEnabled) setChromeOptimistic(undefined);
  }, [chromeEnabled, chromeOptimistic]);
  useEffect(() => {
    if (profileOptimistic !== undefined && profileOptimistic === (browserProfileId ?? null)) setProfileOptimistic(undefined);
  }, [browserProfileId, profileOptimistic]);

  const fail = (message: string, err: unknown) => pushNotice({ level: 'error', message, detail: errorMessage(err) });

  const toggleChrome = async (on: boolean) => {
    setChromeOptimistic(on);
    setChromeBusy('toggle');
    try {
      await api.conversations.setChrome(conversationId, on);
    } catch (err) {
      setChromeOptimistic(undefined);
      fail(on ? "Couldn't turn on Claude in Chrome" : "Couldn't turn off Claude in Chrome", err);
    } finally {
      setChromeBusy(undefined);
    }
  };

  const checkChrome = async () => {
    setChromeBusy('check');
    try {
      await api.conversations.checkChrome(conversationId);
    } catch (err) {
      fail("Couldn't check Chrome", err);
    } finally {
      setChromeBusy(undefined);
    }
  };

  const selectChromeBrowser = async (b: ChromeBrowser) => {
    setChromeBusy(b.deviceId);
    try {
      await api.conversations.selectChromeBrowser(conversationId, b.deviceId);
    } catch (err) {
      fail(`Couldn't switch to ${b.name}`, err);
    } finally {
      setChromeBusy(undefined);
    }
  };

  const setProfile = async (profileId: string | null) => {
    if (profileId === (shownProfileId ?? null)) return;
    setProfileOptimistic(profileId);
    try {
      await api.conversations.setBrowserProfile(conversationId, profileId);
    } catch (err) {
      setProfileOptimistic(undefined);
      fail("Couldn't change the agent browser", err);
    }
  };

  const onOpenChange = (open: boolean) => {
    // Opening the popover refreshes a stale Claude in Chrome answer (a browser may have connected since), at most once a minute.
    if (!open || !shownChrome || !running || !chrome?.launched || chrome.status === 'checking') return;
    const now = Date.now();
    if (now - (chrome.checkedAt ?? 0) < STALE_CHECK_MS || now - lastAuto.current < STALE_CHECK_MS) return;
    lastAuto.current = now;
    void checkChrome();
  };

  const who = account?.identity.email ?? account?.alias;

  return (
    <Popover onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          data-testid="browser-indicator"
          data-state-tone={tone}
          data-agent-active={live || undefined}
          data-waiting={waiting || undefined}
          className={cn(
            'mr-1.5 inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-[7px] border border-border px-2 transition-colors duration-150 hover:bg-surface-2 data-[state=open]:bg-surface-2',
            tone === 'off' && 'border-dashed',
            // B9: Claude is using the browser. The accent stays under reduced motion; only the icon's pulse stops.
            live && 'border-primary/55 light:border-primary-text/50',
          )}
        >
          <AppWindowMac
            size={12}
            aria-hidden
            className={cn(
              'shrink-0',
              live ? 'mux-live-pulse text-primary light:text-primary-text' : tone === 'off' ? 'text-text-4' : 'text-text-3',
            )}
          />
          {profile && <ProfileDot color={profile.color} />}
          {/* A narrow toolbar (a small window with the right panel open) keeps the chip's dots and badge and drops the name, which the
              label still says: the seven tabs and the two chips otherwise overlap. */}
          <span
            className={cn(
              'max-w-[140px] truncate text-[11px] leading-[14px]',
              profile && '@max-[700px]/tabs:hidden',
              tone === 'off' ? 'text-text-3' : 'text-[color-mix(in_srgb,var(--mux-text-2)_90%,var(--mux-text-3))]',
            )}
          >
            {text}
          </span>
          {tabs > 0 && <TabsBadge count={tabs} waiting={waiting} />}
          {tone !== 'off' && <StatusDot tone={tone} />}
          <ChevronDown size={11} aria-hidden className="shrink-0 text-text-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent width="md" align="end" className="w-[340px]" data-testid="browser-popover">
        <section className="flex flex-col gap-2.5 border-b border-border px-3.5 py-3" aria-label="Agent browser" data-testid="agent-browser-section">
          <div>
            <div className="text-[13px] font-medium text-text">Agent browser</div>
            <p className="mt-0.5 text-[12px] text-text-2">A Chrome profile only agents use, signed in to your tools.</p>
          </div>
          <AgentBrowserBody
            profiles={profiles}
            profile={profile}
            status={profileStatus}
            agent={agent}
            presence={{ ...presence, live, waiting }}
            sites={browser?.sites ?? []}
            onSelect={(id) => void setProfile(id)}
          />
        </section>
        <section aria-label="Claude in Chrome" data-testid="chrome-section">
          <div className="border-b border-border px-3.5 py-3">
            <Switch
              label="Claude in Chrome"
              description="Claude can open pages, click, fill forms and take screenshots in Chrome. It asks before acting on a site."
              checked={shownChrome && !superseded}
              disabled={chromeBusy === 'toggle' || superseded}
              onCheckedChange={(v) => void toggleChrome(v)}
            />
          </div>
          <div className="flex flex-col gap-2 px-3.5 py-3 text-[12px] text-text-2" data-testid="chrome-status">
            {superseded ? (
              // §5.19: the agent profile supersedes it. Said here rather than hidden, so the choice doesn't seem to have been lost.
              <p data-testid="chrome-superseded">
                Paused while this session has an agent browser. Claude in Chrome acts in your own Chrome, which comes to the front; the
                agent browser works out of sight.{shownChrome ? ' Choose None above and it comes back on.' : ''}
              </p>
            ) : (
              <ChromeStatusBody
                enabled={shownChrome} chrome={chrome} running={running} who={who} busy={chromeBusy}
                onCheck={() => void checkChrome()} onSelect={(b) => void selectChromeBrowser(b)}
              />
            )}
          </div>
          <div className="border-t border-border bg-elevated-footer px-3.5 py-2 text-[11px] leading-snug text-text-3">
            Chrome connects through the Claude in Chrome extension, signed in with the same Claude account as the session
            {who ? <> (<span className="font-mono">{who}</span>)</> : null}. Each account needs its own Chrome profile.
          </div>
        </section>
      </PopoverContent>
    </Popover>
  );
}

/** B9: the session's own open tabs, on the chip; a warning dot on it when a page waits for the owner. */
function TabsBadge({ count, waiting }: { count: number; waiting: boolean }) {
  return (
    <span
      aria-hidden
      data-testid="browser-indicator-tabs"
      className="relative inline-flex h-4 shrink-0 items-center gap-0.5 rounded-[4px] bg-surface-3 px-1 text-text-2"
    >
      <PanelsTopLeft size={11} strokeWidth={2} />
      <span className="font-mono text-[10px] leading-none tabular">{count}</span>
      {waiting && <span data-testid="browser-indicator-waiting" className="absolute -top-[3px] -right-[3px] size-1.5 rounded-full bg-warning ring-2 ring-bg" />}
    </span>
  );
}

function AgentBrowserBody({ profiles, profile, status, agent, presence, sites, onSelect }: {
  profiles: BrowserProfile[]; profile?: BrowserProfile; status?: BrowserProfileStatus; agent?: ReturnType<typeof agentState>; presence: BrowserPresence;
  sites: string[]; onSelect(profileId: string | null): void;
}) {
  const openToSignIn = useBrowserStore((s) => s.openToSignIn);
  const stop = useBrowserStore((s) => s.stop);
  const setWindowVisible = useBrowserStore((s) => s.setWindowVisible);
  const [busy, setBusy] = useState<'signin' | 'stop' | 'window'>();

  if (profiles.length === 0) {
    return (
      <div className="flex items-center justify-between gap-3 text-[12px] text-text-2">
        <p>No profiles yet.</p>
        <Button size="sm" variant="secondary" onClick={() => useUiStore.getState().navigate({ name: 'settings' })}>Create one in Settings</Button>
      </div>
    );
  }

  const run = async (kind: 'signin' | 'stop', id: string) => {
    setBusy(kind);
    try {
      await (kind === 'signin' ? openToSignIn(id) : stop(id));   // the store reports its own failure as a notice
    } finally {
      setBusy(undefined);
    }
  };

  const toggleWindow = async (id: string, visible: boolean) => {
    setBusy('window');
    try {
      await setWindowVisible(id, visible);
    } finally {
      setBusy(undefined);
    }
  };

  const options: SelectOption[] = [
    { value: NO_PROFILE, label: 'None' },
    ...profiles.map((p) => ({ value: p.id, label: p.name, leading: <ProfileDot color={p.color} /> })),
  ];

  return (
    <>
      <Select
        aria-label="Agent browser profile"
        value={profile?.id ?? NO_PROFILE}
        options={options}
        onValueChange={(v) => onSelect(v === NO_PROFILE ? null : v)}
      />
      {profile && status && agent && (
        <div className="flex flex-col gap-2 text-[12px] text-text-2">
          <p className={cn('flex items-center gap-2', agent.tone === 'error' && 'selectable break-words text-error-text')} data-testid="agent-browser-status">
            <StatusDot tone={agent.tone} />
            <span className="min-w-0">{agent.text}</span>
          </p>
          {presence.live && (
            <p className="flex min-w-0 items-center gap-2" data-testid="agent-browser-using">
              <span aria-hidden className="mux-live-pulse size-[7px] shrink-0 rounded-full bg-primary" />
              <span className="min-w-0 truncate">Claude is using it: {browserActionLabel(presence.tool ?? '')}</span>
              {presence.url && siteOf(presence.url) && (
                <span className="min-w-0 shrink truncate font-mono text-[11.5px] text-text-3">{new URL(presence.url).host}</span>
              )}
            </p>
          )}
          {presence.waiting && (
            <p className="flex items-center gap-2" data-testid="agent-browser-waiting">
              <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-warning" />
              A page is waiting for you.
            </p>
          )}
          {sites.length > 0 && (
            <p className="text-[11.5px] break-words text-text-3">
              Allowed this session: <span className="font-mono">{sites.join(', ')}</span>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {/* The in-app browser (§5.19a): the session's Browser tab, whatever its Chrome is doing (its empty state says). */}
            <PopoverClose asChild>
              <Button
                size="sm"
                variant="secondary"
                icon={AppWindowMac}
                shortcut="⌘7"
                onClick={() => useUiStore.getState().setSessionTab('browser')}
                data-testid="browser-indicator-show"
              >
                Show browser
              </Button>
            </PopoverClose>
            <Button size="sm" variant="secondary" icon={LogIn} loading={busy === 'signin'} disabled={!!busy} onClick={() => void run('signin', profile.id)}>
              Sign in to sites…
            </Button>
            {/* Only a running, non-headless Chrome has a window to show or hide — `windowVisible` is absent for every other state. */}
            {status.windowVisible !== undefined && (
              <Button
                size="sm"
                variant="secondary"
                icon={status.windowVisible ? EyeOff : Eye}
                loading={busy === 'window'}
                disabled={!!busy}
                onClick={() => void toggleWindow(profile.id, !status.windowVisible)}
              >
                {status.windowVisible ? 'Hide window' : 'Show window'}
              </Button>
            )}
            {(status.state === 'running' || status.state === 'starting') && (
              <Button size="sm" variant="ghost" loading={busy === 'stop'} disabled={!!busy} onClick={() => void run('stop', profile.id)}>Close Chrome</Button>
            )}
            {/* On macOS closing the window leaves that Chrome running: Done signing in quits it, so agents can use the profile again. */}
            {status.state === 'signing_in' && (
              <Button size="sm" variant="primary" loading={busy === 'stop'} disabled={!!busy} onClick={() => void run('stop', profile.id)}>
                Done signing in
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

function ChromeStatusBody({ enabled, chrome, running, who, busy, onCheck, onSelect }: {
  enabled: boolean; chrome?: ChromeSessionState; running: boolean; who?: string; busy?: string;
  onCheck(): void; onSelect(browser: ChromeBrowser): void;
}) {
  const checkAgain = (
    <Button size="sm" variant="secondary" icon={RotateCw} loading={busy === 'check'} disabled={!!busy} onClick={onCheck}>Check again</Button>
  );
  if (!enabled) {
    return chrome?.launched
      ? <p>Chrome turns off when the current task finishes.</p>
      : <p>Off for this session. Turning it on restarts a running session.</p>;
  }
  if (chrome?.pending || (running && !chrome?.launched)) return <p>Chrome turns on when the current task finishes.</p>;
  if (!running) return <p>On. Chrome connects when the session starts.</p>;
  if (chrome?.status === 'checking' && !chrome.browsers?.length) {
    return <p className="flex items-center gap-2 text-text-3"><Spinner size={12} />Checking which browsers are connected…</p>;
  }
  if (chrome?.status === 'connected' && chrome.browsers?.length) {
    const inUse = chrome.browsers.length === 1 ? chrome.browsers[0]!.deviceId : chrome.pairedDeviceId;
    return (
      <>
        <ul className="flex flex-col gap-1" aria-label="Connected browsers">
          {chrome.browsers.map((b) => (
            <li key={b.deviceId} className="flex min-h-8 min-w-0 items-center gap-2.5 rounded-[7px] px-1">
              <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-success" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] text-text">{b.name}</span>
                {b.osPlatform && <span className="block truncate text-[10.5px] text-text-4">{b.osPlatform}{b.isLocal ? ' · this Mac' : ''}</span>}
              </span>
              {b.deviceId === inUse ? (
                <span className="shrink-0 text-[11px] text-text-3">In use</span>
              ) : (
                <Button size="sm" variant="ghost" loading={busy === b.deviceId} disabled={!!busy} onClick={() => onSelect(b)}>Use</Button>
              )}
            </li>
          ))}
        </ul>
        {chrome.browsers.length > 1 && !inUse && <p className="text-[11.5px] text-text-3">Claude asks which browser to use. Pick one to skip the question.</p>}
        <div>{checkAgain}</div>
      </>
    );
  }
  if (chrome?.status === 'unavailable') {
    return (
      <>
        <p className="text-error-text">Claude in Chrome isn't available in this session.</p>
        {chrome.message && <p className="selectable text-[11.5px] break-words text-text-3">{chrome.message}</p>}
        <div>{checkAgain}</div>
      </>
    );
  }
  if (chrome?.status === 'not_connected') {
    return (
      <>
        <p>No Chrome is connected for {who ? <span className="font-mono">{who}</span> : 'this account'}. Open Chrome, add Claude in Chrome and sign in to it with that account.</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" icon={ExternalLink} onClick={() => void api.app.openExternal(CHROME_EXTENSION_URL)}>Get the extension</Button>
          {checkAgain}
        </div>
      </>
    );
  }
  return <div>{checkAgain}</div>;
}
