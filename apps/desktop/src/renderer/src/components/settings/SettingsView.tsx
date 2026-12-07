// Settings (AppSettings via appStore.updateSettings, in the DESIGN §4 language: section labels over bordered cards of rows):
// Claude Code binary (source, versions, warning) · Grok Build binary (system or custom, the version and the warn-and-run notice; DESIGN
// §6.22, ARCHITECTURE §5.3b) · usage polling + warning threshold · safety (cross-organisation confirmation) ·
// defaults (account and permission mode for new sessions, worktrees folder, project folders, shell aliases) · browser ·
// notifications (DESIGN §6.16, settings.notifications) ·
// remote control (DESIGN §6.15, its own section because remoteStore, not AppSettings, owns it) · appearance (theme, text size,
// the Agents tab's default view, what the mouse wheel does on its graph) ·
// about (version, data folder) + re-run setup.

import { FolderOpen, FolderPlus, RefreshCw, RotateCcw, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { AgentsViewKind, AppSettings, GraphMouseWheel, PermissionMode } from '@shared/models';
import { CHROME_EXTENSION_URL } from '@shared/chrome';
import { ALL_MODES, DEFAULT_MODES, MODE_META } from '@shared/permissionModes';
import { defaultAccountUnavailable } from '@shared/providers';
import { DEFAULT_UI_SCALE, ZOOM_STEPS, zoomPercent } from '@shared/zoom';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { tildify } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { SegmentedControl, Switch } from '../ui/Controls';
import { IconButton } from '../ui/IconButton';
import { SectionLabel } from '../ui/SectionLabel';
import { Select } from '../ui/Select';
import { Banner, EmptyState, Skeleton } from '../ui/Surfaces';
import { BackButton } from '../layout/BackButton';
import { BrowserProfilesSection } from './BrowserProfilesSection';
import { COMPUTER_SECTION_ID, ComputerControlSection } from './ComputerControlSection';
import { officeAvailability } from '../session/agents/office/officeAvailability';
import { NotificationsSection } from './NotificationsSection';
import { RemoteSection } from './RemoteSection';
import { StorageSection } from './StorageSection';

const FIRST_AVAILABLE = '__first_available__';

export const POLL_OPTIONS = [5, 10, 15, 30, 60] as const;
export const WARN_OPTIONS = [70, 75, 80, 85, 90, 95] as const;

// Labels come from MODE_META so Settings names each mode identically to the composer chip, menu, badges and palette (no
// 'Ask before edits' vs 'Ask' split — and 'Ask'/default correctly asks before ALL tools, not only edits). Descriptions are the
// fuller Settings copy.
export const PERMISSION_MODE_DESCRIPTIONS: Readonly<Record<PermissionMode, string>> = {
  default: 'Claude asks before editing files or running commands',
  acceptEdits: 'File edits apply without asking; commands still ask',
  plan: 'Claude plans and reads, but does not change anything',
  auto: 'Claude decides, and only asks before actions it judges risky',
  bypassPermissions: 'Nothing asks first — use only in a sandbox or throwaway worktree',
  dontAsk: 'Denies anything not already allowed, without asking',
};
export const PERMISSION_MODE_LABELS: Readonly<Record<PermissionMode, { label: string; description: string }>> = Object.fromEntries(
  ALL_MODES.map((m) => [m, { label: MODE_META[m].title, description: PERMISSION_MODE_DESCRIPTIONS[m] }]),
) as Record<PermissionMode, { label: string; description: string }>;

export function SettingsView() {
  const settings = useAppStore((s) => s.settings);
  const status = useAppStore((s) => s.status);

  if (!settings) {
    // R3: the way back is there before the settings load (or when they can't).
    return status === 'error' ? (
      <div className="flex min-h-0 flex-1 flex-col px-8 pt-7">
        <BackButton className="self-start" />
        <EmptyState className="flex-1" icon={TriangleAlert} tone="error" title="Settings aren't available" />
      </div>
    ) : (
      <div className="flex flex-col gap-4 px-8 py-7" aria-busy="true" aria-label="Loading settings">
        <BackButton className="-mb-1 self-start" />
        <Skeleton height={22} width={160} />
        <Skeleton height={140} rounded="md" />
        <Skeleton height={140} rounded="md" />
      </div>
    );
  }
  return <SettingsBody settings={settings} />;
}

function SettingsBody({ settings }: { settings: AppSettings }) {
  const appInfo = useAppStore((s) => s.appInfo);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const theme = settings.theme;
  const home = appInfo?.home;
  // `#/settings/computer-control` opens Settings at that section (the chip's "Open Settings", setup's Finish); `#/settings/storage` at
  // Storage (a session window's "Open Archived", DESIGN §6.20).
  const section = useUiStore((s) => (s.route.name === 'settings' ? s.route.section : undefined));
  useEffect(() => {
    if (!section) return;
    const anchor = section === 'computer-control' ? `${COMPUTER_SECTION_ID}-section` : 'storage-section';
    // Scroll Settings' own scroller only: scrollIntoView would also scroll the window's root, which hides the title bar.
    const frame = requestAnimationFrame(() => {
      const el = document.getElementById(anchor) ?? document.querySelector<HTMLElement>(`[data-testid="${anchor}"]`);
      const scroller = el?.closest<HTMLElement>('[data-testid="settings-view"]');
      if (el && scroller) scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 24;
    });
    return () => cancelAnimationFrame(frame);
  }, [section]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="settings-view">
      <div className="mx-auto flex w-full max-w-[780px] flex-col gap-6 px-8 pt-7 pb-12">
        <BackButton className="-mb-3 self-start" />
        <header className="flex flex-col gap-[3px]">
          <h1 className="type-page-title">Settings</h1>
          <p className="text-[12.5px] text-text-2">Preferences for MuxCode on this Mac. Claude Code's own settings stay in each account's profile.</p>
        </header>

        <BinarySection settings={settings} home={home} />
        <GrokBinarySection settings={settings} home={home} />

        <Section title="Usage">
          <Row label="Check idle accounts every" description="How often MuxCode refreshes usage for accounts without a running session.">
            <Select
              className="w-[180px]"
              aria-label="Usage polling interval"
              value={String(settings.idlePollMinutes)}
              onValueChange={(v) => void updateSettings({ idlePollMinutes: Number(v) })}
              options={withCurrent(POLL_OPTIONS, settings.idlePollMinutes).map((m) => ({ value: String(m), label: `${m} minutes` }))}
            />
          </Row>
          <Row label="Warn when usage reaches" description="Accounts at or above this share of a 5-hour or weekly limit show as near the limit.">
            <Select
              className="w-[180px]"
              aria-label="Usage warning threshold"
              value={String(settings.warnThresholdPct)}
              onValueChange={(v) => void updateSettings({ warnThresholdPct: Number(v) })}
              options={withCurrent(WARN_OPTIONS, settings.warnThresholdPct).map((p) => ({ value: String(p), label: `${p}%` }))}
            />
          </Row>
          <RefreshUsageRow />
        </Section>

        <Section title="Safety">
          <Row>
            <Switch
              label="Confirm before continuing across organisations"
              description="Ask before a conversation's history moves between a personal account and an organisation account, or between two organisations."
              checked={settings.confirmCrossOrgSwitch}
              onCheckedChange={(v) => void updateSettings({ confirmCrossOrgSwitch: v })}
            />
          </Row>
        </Section>

        <DefaultsSection settings={settings} home={home} />

        <PermissionsSection settings={settings} />

        <Section title="Browser">
          <Row>
            <Switch
              label="Claude in Chrome for new sessions"
              description={(
                <>
                  New sessions can open pages, click, fill forms and take screenshots in Chrome, asking before each site. Chrome connects
                  through the Claude in Chrome extension, signed in with the same Claude account as the session. Turn it on or off for one
                  session from its toolbar.{' '}
                  <button
                    type="button"
                    className="font-medium text-text underline-offset-2 hover:underline"
                    onClick={() => void api.app.openExternal(CHROME_EXTENSION_URL)}
                  >
                    Get the extension
                  </button>
                </>
              )}
              checked={settings.claudeInChrome === true}
              onCheckedChange={(v) => void updateSettings({ claudeInChrome: v })}
            />
          </Row>
          <BrowserProfilesSection settings={settings} />
        </Section>

        {/* Computer control (plan §6.3) sits after Browser: both are Claude reaching outside the session. */}
        <ComputerControlSection settings={settings} />

        {/* Notifications sits next to Remote control: both are about a session reaching you when you are not looking at it. */}
        <NotificationsSection settings={settings} />

        <RemoteSection />

        <StorageSection />

        <Section title="Appearance">
          <Row label="Theme" description="System follows the macOS appearance. Light and Dark keep MuxCode in one theme.">
            <SegmentedControl<AppSettings['theme']>
              aria-label="Theme"
              value={theme}
              onValueChange={(v) => void useAppStore.getState().setThemePreference(v)}
              options={[
                { value: 'system', label: 'System' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ]}
            />
          </Row>
          <Row label="Text size" description="Scales the whole interface, not just the text. ⌘+ and ⌘− step it; ⌘0 returns to 100%.">
            <Select
              className="w-[180px]"
              aria-label="Text size"
              value={String(settings.uiScale ?? DEFAULT_UI_SCALE)}
              onValueChange={(v) => void useAppStore.getState().setUiScale(Number(v))}
              options={withCurrent(ZOOM_STEPS, settings.uiScale ?? DEFAULT_UI_SCALE).map((s) => ({ value: String(s), label: zoomPercent(s) }))}
            />
          </Row>
          <Row
            label="Agents view"
            description="What a session's Agents tab opens with. Graph shows phases and live monitors; Office is the 3D night-shift room; List is the plain list."
          >
            <AgentsViewSetting value={settings.agentsView ?? 'graph'} onChange={(v) => void updateSettings({ agentsView: v })} />
          </Row>
          <Row
            label="Mouse wheel"
            description="On the Agents graph. Zooms: a mouse wheel zooms about the pointer, and a trackpad still scrolls. Scrolls: the wheel scrolls too. ⌘ + scroll and a pinch zoom either way."
          >
            <SegmentedControl<GraphMouseWheel>
              aria-label="Mouse wheel"
              value={settings.graphMouseWheel ?? 'zoom'}
              onValueChange={(v) => void updateSettings({ graphMouseWheel: v })}
              options={[
                { value: 'zoom', label: 'Zooms' },
                { value: 'scroll', label: 'Scrolls' },
              ]}
            />
          </Row>
          {/* ARCHITECTURE §5.8f: a WebFetch monitor shows MuxCode's own picture of the page. On unless turned off. */}
          <Row>
            <Switch
              label="Show fetched pages on agent monitors"
              description="MuxCode loads the page itself, without scripts or cookies, public sites only."
              checked={settings.agentPageSnapshots !== false}
              onCheckedChange={(v) => void updateSettings({ agentPageSnapshots: v })}
            />
          </Row>
        </Section>

        <AboutSection home={home} />
      </div>
    </div>
  );
}

/**
 * Only the views that are actually built are offered (DESIGN §6.1 "Agents view styles"): Office is disabled, with the reason as its
 * tooltip, until its chunk ships or when this Mac cannot run it (WebGL 2 with hardware graphics).
 */
function AgentsViewSetting({ value, onChange }: { value: AgentsViewKind; onChange(v: AgentsViewKind): void }) {
  const office = useMemo(() => officeAvailability(), []);
  return (
    <SegmentedControl<AgentsViewKind>
      aria-label="Agents view"
      value={value}
      onValueChange={onChange}
      options={[
        { value: 'graph', label: 'Graph' },
        { value: 'office', label: 'Office', disabledReason: office.ok ? undefined : office.reason },
        { value: 'list', label: 'List' },
      ]}
    />
  );
}

function withCurrent<T extends number>(options: readonly T[], current: number): number[] {
  return options.includes(current as T) ? [...options] : [...options, current].sort((a, b) => a - b);
}

// ---- layout helpers ------------------------------------------------------------------------------------------------------------

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  const id = `settings-${title.toLowerCase().replace(/[^a-z]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <SectionLabel as="h2" id={id} className="px-0.5" action={aside}>
        {title}
      </SectionLabel>
      <div className="divide-y divide-border-soft rounded-[11px] border border-border bg-surface">{children}</div>
    </section>
  );
}

function Row({ label, description, children, className }: { label?: ReactNode; description?: ReactNode; children?: ReactNode; className?: string }) {
  if (!label) return <div className={cn('px-4 py-3.5', className)}>{children}</div>;
  return (
    <div className={cn('flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3.5', className)}>
      <div className="min-w-[240px] flex-1">
        <div className="text-[13px] font-medium text-text">{label}</div>
        {description && <p className="mt-0.5 text-[12px] leading-relaxed text-text-2">{description}</p>}
      </div>
      {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
    </div>
  );
}

function PathBox({ path, home, placeholder }: { path?: string; home?: string; placeholder: string }) {
  return (
    <span
      title={path}
      className={cn(
        'inline-flex h-8 max-w-[300px] min-w-0 items-center rounded-control border border-border bg-surface-2 px-2.5',
        path ? 'selectable font-mono text-[11.5px] text-text' : 'text-[12px] text-text-3',
      )}
    >
      <span className="truncate">{path ? tildify(path, home) : placeholder}</span>
    </span>
  );
}

async function pickDirectory(): Promise<string | null> {
  try {
    return await api.app.pickDirectory();
  } catch (err) {
    useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't open the folder picker", detail: errorMessage(err) });
    return null;
  }
}

// ---- sections ------------------------------------------------------------------------------------------------------------------

function BinarySection({ settings, home }: { settings: AppSettings; home?: string }) {
  const binary = useAppStore((s) => s.appInfo?.binary);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [customPath, setCustomPath] = useState(settings.customBinaryPath ?? '');
  const [customError, setCustomError] = useState<string>();

  useEffect(() => setCustomPath(settings.customBinaryPath ?? ''), [settings.customBinaryPath]);

  /** AppInfo.binary is resolved in main; refetch it after a change without re-entering the boot skeleton. */
  const refreshInfo = async () => {
    try {
      const info = await api.app.getInfo();
      useAppStore.setState({ appInfo: info });
    } catch {
      /* the next launch shows it */
    }
  };

  const setSource = async (source: AppSettings['claudeBinary']) => {
    if (source === 'custom' && !settings.customBinaryPath) {
      await updateSettings({ claudeBinary: source });
      return;
    }
    if (await updateSettings({ claudeBinary: source })) await refreshInfo();
  };

  const saveCustom = async () => {
    const p = customPath.trim();
    if (p === (settings.customBinaryPath ?? '')) return setCustomError(undefined);
    if (!p.startsWith('/')) return setCustomError('Enter an absolute path, e.g. /opt/homebrew/bin/claude');
    setCustomError(undefined);
    if (await updateSettings({ customBinaryPath: p, claudeBinary: 'custom' })) await refreshInfo();
  };

  // A release build carries no claude (BinaryInfo.bundled false, docs/RELEASING.md): no Bundled to offer, and the stored default
  // 'bundled' runs the system install, so it reads as System. The resolver's warning already says what is missing and what runs.
  const hasBundled = binary?.bundled !== false;
  const shownSource = !hasBundled && settings.claudeBinary === 'bundled' ? 'system' : settings.claudeBinary;
  const notInstalled = !!binary && !binary.path && binary.source !== 'env';

  return (
    <Section title="Claude Code">
      <Row
        label="Binary"
        description={hasBundled ? 'Which claude executable runs sessions, sign-in and usage checks.'
          : "Which claude executable runs sessions, sign-in and usage checks. This build of MuxCode doesn't include one."}
      >
        <SegmentedControl<AppSettings['claudeBinary']>
          aria-label="Claude Code binary"
          value={shownSource}
          onValueChange={(v) => void setSource(v)}
          options={[
            ...(hasBundled ? [{ value: 'bundled' as const, label: 'Bundled' }] : []),
            { value: 'system', label: 'System' },
            { value: 'custom', label: 'Custom' },
          ]}
        />
      </Row>
      {settings.claudeBinary === 'custom' && (
        <Row label="Custom path" description="Absolute path to a claude executable.">
          <div className="flex flex-col items-end gap-1">
            <input
              value={customPath}
              aria-label="Custom claude path"
              aria-invalid={customError ? true : undefined}
              placeholder="/opt/homebrew/bin/claude"
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setCustomPath(e.target.value)}
              onBlur={() => void saveCustom()}
              onKeyDown={(e) => {
                // Blur saves (onBlur), so Enter doesn't save twice.
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className={cn(
                'selectable h-8 w-[300px] rounded-control border bg-surface-2 px-2.5 font-mono text-[11.5px] text-text outline-none transition-colors duration-150 placeholder:text-text-4 focus:border-primary light:bg-surface',
                customError ? 'border-error' : 'border-border light:border-border-strong',
              )}
            />
            {customError && (
              <span role="alert" className="text-[11.5px] text-error">
                {customError}
              </span>
            )}
          </div>
        </Row>
      )}
      <div data-testid="claude-binary-info" className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 px-4 py-3.5 text-[12px]">
        <span className="text-text-3">In use</span>
        <span className="flex min-w-0 items-center gap-2">
          {binary && !binary.path ? (
            <span className="text-text-3">None</span>
          ) : (
            <span className="selectable truncate font-mono text-[11.5px] text-text" title={binary?.path}>{binary ? tildify(binary.path, home) : '—'}</span>
          )}
          {binary?.version && <span className="shrink-0 font-mono text-[11.5px] text-text-2">{binary.version}</span>}
          {binary?.source === 'env' && <span className="shrink-0 text-[11px] text-warning">MUXCODE_CLAUDE_BIN override</span>}
        </span>
        <span className="text-text-3">System</span>
        <span className="flex min-w-0 items-center gap-2">
          {binary?.systemPath ? (
            <>
              <span className="selectable truncate font-mono text-[11.5px] text-text-2" title={binary.systemPath}>{tildify(binary.systemPath, home)}</span>
              <span className="shrink-0 font-mono text-[11.5px] text-text-3">{binary.systemVersion ?? 'unknown version'}</span>
            </>
          ) : (
            <span className="text-text-3">Not found</span>
          )}
        </span>
      </div>
      {binary?.warning && (
        <div className="px-3 py-3">
          <Banner tone="warning" icon={TriangleAlert} title={notInstalled ? 'Install Claude Code' : 'Check the Claude Code binary'}>
            {binary.warning}
          </Banner>
        </div>
      )}
    </Section>
  );
}

/**
 * Settings › Grok Build (DESIGN §6.22): which grok runs Grok sessions, sign-in and credit checks — the login-shell PATH's grok-native
 * (System) or an absolute path (Custom) — and what main resolved (AppInfo.grokBinary, ARCHITECTURE §5.3b): the one in use with its
 * version, the PATH's, and the resolve's warning, which carries the warn-and-run notice for a version other than the tested one. No grok
 * ships with MuxCode, so there is no Bundled. A phone never changes these (SETTINGS_NEVER).
 */
function GrokBinarySection({ settings, home }: { settings: AppSettings; home?: string }) {
  const binary = useAppStore((s) => s.appInfo?.grokBinary);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const source = settings.grokBinary ?? 'system';
  const [customPath, setCustomPath] = useState(settings.customGrokBinaryPath ?? '');
  const [customError, setCustomError] = useState<string>();

  useEffect(() => setCustomPath(settings.customGrokBinaryPath ?? ''), [settings.customGrokBinaryPath]);

  /** AppInfo.grokBinary is resolved again in main after a change; refetch it without re-entering the boot skeleton. */
  const refreshInfo = async () => {
    try {
      const info = await api.app.getInfo();
      useAppStore.setState({ appInfo: info });
    } catch {
      /* the next launch shows it */
    }
  };

  const setSource = async (next: NonNullable<AppSettings['grokBinary']>) => {
    if (next === 'custom' && !settings.customGrokBinaryPath) {
      await updateSettings({ grokBinary: next });
      return;
    }
    if (await updateSettings({ grokBinary: next })) await refreshInfo();
  };

  const saveCustom = async () => {
    const p = customPath.trim();
    if (p === (settings.customGrokBinaryPath ?? '')) return setCustomError(undefined);
    if (!p.startsWith('/')) return setCustomError('Enter an absolute path, e.g. /opt/homebrew/bin/grok');
    setCustomError(undefined);
    if (await updateSettings({ customGrokBinaryPath: p, grokBinary: 'custom' })) await refreshInfo();
  };

  return (
    <Section title="Grok Build">
      <Row label="Binary" description="Which grok runs Grok sessions, sign-in and credit checks. MuxCode doesn't include one.">
        <SegmentedControl<NonNullable<AppSettings['grokBinary']>>
          aria-label="Grok binary"
          value={source}
          onValueChange={(v) => void setSource(v)}
          options={[
            { value: 'system', label: 'System' },
            { value: 'custom', label: 'Custom' },
          ]}
        />
      </Row>
      {source === 'custom' && (
        <Row label="Custom path" description="Absolute path to a grok executable, outside any Grok home.">
          <div className="flex flex-col items-end gap-1">
            <input
              value={customPath}
              aria-label="Custom grok path"
              aria-invalid={customError ? true : undefined}
              placeholder="/opt/homebrew/bin/grok"
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setCustomPath(e.target.value)}
              onBlur={() => void saveCustom()}
              onKeyDown={(e) => {
                // Blur saves (onBlur), so Enter doesn't save twice.
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className={cn(
                'selectable h-8 w-[300px] rounded-control border bg-surface-2 px-2.5 font-mono text-[11.5px] text-text outline-none transition-colors duration-150 placeholder:text-text-4 focus:border-primary light:bg-surface',
                customError ? 'border-error' : 'border-border light:border-border-strong',
              )}
            />
            {customError && (
              <span role="alert" className="text-[11.5px] text-error">
                {customError}
              </span>
            )}
          </div>
        </Row>
      )}
      <div className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 px-4 py-3.5 text-[12px]" data-testid="grok-binary-info">
        <span className="text-text-3">In use</span>
        <span className="flex min-w-0 items-center gap-2">
          {binary?.path ? (
            <>
              <span className="selectable truncate font-mono text-[11.5px] text-text" title={binary.path}>{tildify(binary.path, home)}</span>
              {binary.version && <span className="shrink-0 font-mono text-[11.5px] text-text-2">{binary.version}</span>}
              {binary.source === 'env' && <span className="shrink-0 text-[11px] text-warning">MUXCODE_GROK_BIN override</span>}
            </>
          ) : (
            <span className="text-text-3">{binary ? 'None' : '—'}</span>
          )}
        </span>
        <span className="text-text-3">System</span>
        <span className="flex min-w-0 items-center gap-2">
          {binary?.systemPath ? (
            <>
              <span className="selectable truncate font-mono text-[11.5px] text-text-2" title={binary.systemPath}>{tildify(binary.systemPath, home)}</span>
              <span className="shrink-0 font-mono text-[11.5px] text-text-3">{binary.systemVersion ?? 'unknown version'}</span>
            </>
          ) : (
            <span className="text-text-3">Not found</span>
          )}
        </span>
      </div>
      {binary?.warning && (
        <div className="px-3 py-3">
          <Banner tone="warning" icon={TriangleAlert} title="Check the grok binary">
            {binary.warning}
          </Banner>
        </div>
      )}
    </Section>
  );
}

function RefreshUsageRow() {
  const refreshing = useUsageStore((s) => s.refreshing);
  const refresh = useUsageStore((s) => s.refresh);
  return (
    <Row label="Refresh usage now" description="Checks every account. It doesn't send a model request.">
      <Button variant="secondary" size="sm" icon={RefreshCw} loading={refreshing} onClick={() => void refresh()}>
        Refresh
      </Button>
    </Row>
  );
}

function DefaultsSection({ settings, home }: { settings: AppSettings; home?: string }) {
  const accounts = useAccountsStore((s) => s.accounts);
  const setDefault = useAccountsStore((s) => s.setDefault);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const pushNotice = useAppStore((s) => s.pushNotice);

  const addRoot = async () => {
    const dir = await pickDirectory();
    if (!dir) return;
    if (settings.reposRoots.includes(dir)) return pushNotice({ level: 'info', message: `${tildify(dir, home)} is already listed` });
    await updateSettings({ reposRoots: [...settings.reposRoots, dir] });
    void useProjectsStore.getState().loadRecentRepos();
  };
  const removeRoot = async (dir: string) => {
    await updateSettings({ reposRoots: settings.reposRoots.filter((r) => r !== dir) });
    void useProjectsStore.getState().loadRecentRepos();
  };

  return (
    <Section title="Defaults">
      <Row label="Account for new sessions" description="Used when a project has no default of its own.">
        <Select
          className="w-[240px]"
          aria-label="Default account for new sessions"
          value={settings.defaultAccountId && accounts.some((a) => a.id === settings.defaultAccountId) ? settings.defaultAccountId : FIRST_AVAILABLE}
          onValueChange={(v) => void setDefault(v === FIRST_AVAILABLE ? null : v)}
          options={[
            { value: FIRST_AVAILABLE, label: 'First available account' },
            ...accounts.map((a) => {
              // A Grok account can't be the default account in v1 (main refuses it, ARCHITECTURE §2e): listed, with why.
              const grok = defaultAccountUnavailable(a);
              return {
                value: a.id,
                label: <span className="font-mono text-[12.5px]">{a.alias}</span>,
                textValue: a.alias,
                leading: <AccountMonogram account={a} size={20} decorative />,
                ...(grok ? { disabled: true, description: grok } : {}),
              };
            }),
          ]}
        />
      </Row>
      <Row label="Worktrees folder" description="Where “Create git worktree” puts new worktrees, one folder per repository.">
        <PathBox path={settings.worktreesRoot} home={home} placeholder="Not set" />
        <Button
          variant="secondary"
          size="sm"
          icon={FolderOpen}
          onClick={async () => {
            const dir = await pickDirectory();
            if (dir) void updateSettings({ worktreesRoot: dir });
          }}
        >
          Choose…
        </Button>
      </Row>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="min-w-[240px] flex-1">
            <div className="text-[13px] font-medium text-text">Project folders</div>
            <p className="mt-0.5 text-[12px] text-text-2">Where Home looks for recent git repositories.</p>
          </div>
          <Button variant="secondary" size="sm" icon={FolderPlus} onClick={() => void addRoot()}>
            Add folder…
          </Button>
        </div>
        {settings.reposRoots.length === 0 ? (
          <p className="text-[12px] text-text-3">No folders yet.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border-soft overflow-hidden rounded-control border border-border">
            {settings.reposRoots.map((dir) => (
              <li key={dir} className="flex h-9 items-center gap-2 pr-1.5 pl-3">
                <FolderOpen aria-hidden size={13} className="shrink-0 text-text-3" />
                <span className="selectable min-w-0 flex-1 truncate font-mono text-[11.5px] text-text" title={dir}>{tildify(dir, home)}</span>
                <IconButton icon={X} size="sm" label={`Remove ${tildify(dir, home)}`} onClick={() => void removeRoot(dir)} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <Row>
        <Switch
          label="Offer shell aliases"
          description="When you connect an account, suggest adding an alias like claude-client to your shell so the same account works in a terminal."
          checked={settings.offerShellAliases}
          onCheckedChange={(v) => void updateSettings({ offerShellAliases: v })}
        />
      </Row>
    </Section>
  );
}

function PermissionsSection({ settings }: { settings: AppSettings }) {
  const updateSettings = useAppStore((s) => s.updateSettings);
  const allowBypass = !!settings.allowBypassPermissions;
  // Only default | acceptEdits | plan | auto are valid defaults (bypass & dontAsk are never defaults; permissionModes.isDefaultableMode).
  const defaultMode = DEFAULT_MODES.includes(settings.defaultPermissionMode) ? settings.defaultPermissionMode : 'default';

  const toggleBypass = async (on: boolean) => {
    // Turning it off also clears the one-time confirmation, so the warning shows again next time it is enabled.
    await updateSettings(on ? { allowBypassPermissions: true } : { allowBypassPermissions: false, bypassConfirmed: false });
  };

  return (
    <Section title="Permissions">
      <Row label="Default for new sessions" description={PERMISSION_MODE_LABELS[defaultMode].description}>
        <Select
          className="w-[240px]"
          aria-label="Default permission mode"
          value={defaultMode}
          onValueChange={(v) => void updateSettings({ defaultPermissionMode: v as PermissionMode })}
          options={DEFAULT_MODES.map((m) => ({ value: m, label: PERMISSION_MODE_LABELS[m].label }))}
        />
      </Row>
      <Row>
        <Switch
          label="Allow bypass permissions mode"
          description="Lets a session skip every permission prompt and run tools and edit files without asking. Off by default; each session still confirms the first time it switches to Bypass."
          checked={allowBypass}
          onCheckedChange={(v) => void toggleBypass(v)}
        />
      </Row>
      {allowBypass && (
        <div className="px-3 py-3">
          <Banner tone="error" icon={ShieldAlert} title="Bypass runs without asking">
            A session in Bypass permissions mode edits files and runs commands with no confirmation. Use it only in a sandbox or a
            worktree you can throw away.
          </Banner>
        </div>
      )}
      <div className="flex flex-col gap-1.5 px-4 py-3.5">
        <div className="text-[13px] font-medium text-text">What each mode does</div>
        <dl className="mt-0.5 flex flex-col gap-1.5">
          {ALL_MODES.map((m) => (
            <div key={m} className="flex flex-wrap gap-x-2 text-[12px] leading-relaxed">
              <dt className="min-w-[130px] font-medium text-text">{PERMISSION_MODE_LABELS[m].label}</dt>
              <dd className="min-w-0 flex-1 text-text-2">{PERMISSION_MODE_LABELS[m].description}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Section>
  );
}

function AboutSection({ home }: { home?: string }) {
  const appInfo = useAppStore((s) => s.appInfo);
  const navigate = useUiStore((s) => s.navigate);
  return (
    <Section title="About">
      <Row label="MuxCode" description={appInfo ? `Version ${appInfo.version} · ${appInfo.platform}` : undefined} />
      <Row label="Data folder" description="Accounts, projects, session records and settings. Claude transcripts stay in each account's profile.">
        <PathBox path={appInfo?.userDataDir} home={home} placeholder="—" />
        <Button
          variant="secondary"
          size="sm"
          icon={FolderOpen}
          disabled={!appInfo}
          onClick={async () => {
            try {
              if (appInfo) await api.app.revealPath(appInfo.userDataDir);
            } catch (err) {
              useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't reveal the folder", detail: errorMessage(err) });
            }
          }}
        >
          Reveal
        </Button>
      </Row>
      <Row label="Setup" description="Check this Mac again for Claude Code, Grok Build, accounts, git and projects. Nothing is removed.">
        <Button variant="secondary" size="sm" icon={RotateCcw} onClick={() => navigate({ name: 'onboarding' })}>
          Re-run setup
        </Button>
      </Row>
    </Section>
  );
}
