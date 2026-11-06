// AppSettings defaults and tolerant load (docs/ARCHITECTURE.md §5.1c). Used as `defaults` / `migrate` of the settings JsonStore
// (<userData>/settings.json).

import type { AppSettings, NotificationSettings } from '@shared/models';
import { REMOTE_DEFAULT_PORT } from '@protocol/crypto';
import { isEffortLevel } from '@shared/effort';
import { DEFAULT_UI_SCALE, nearestZoomStep } from '@shared/zoom';
import { isDefaultableMode } from '@shared/permissionModes';
import { DEFAULT_DONE_SOUND, DEFAULT_NEEDS_YOU_SOUND, NOTIFICATION_DEFAULTS, isSystemSound } from '@shared/notifications';
import { defaultReposRoots } from './repos/RecentRepos';

/** Defaults for a home dir. `exists` decides which default repo roots are kept (inject for tests). */
export function defaultSettings(home: string, exists: (p: string) => boolean): AppSettings {
  const h = home.replace(/\/+$/, '');
  return {
    onboardingComplete: false,
    claudeBinary: 'bundled',
    idlePollMinutes: 10,
    warnThresholdPct: 85,
    confirmCrossOrgSwitch: true,
    theme: 'system',
    uiScale: DEFAULT_UI_SCALE,
    newAccountDirPrefix: `${h}/.claude-`,
    defaultPermissionMode: 'default',
    allowBypassPermissions: false,   // opt-in launch gate for bypassPermissions mode (docs/ARCHITECTURE.md §5.3 / §5.8)
    bypassConfirmed: false,          // the in-app "Don't ask again" for the bypass confirmation dialog (NOT the CLI's own consent)
    worktreesRoot: `${h}/.muxcode/worktrees`,
    reposRoots: defaultReposRoots(h, exists),
    rightPanelOpen: true,
    offerShellAliases: true,
    defaultEffort: null,
    claudeInChrome: false,           // new sessions start with Claude in Chrome off (Conversation.chrome, TF 5.13)
    remoteEnabled: false,            // remote control is off until the owner turns it on; the socket is not bound at all (REMOTE.md §5.1)
    remotePort: REMOTE_DEFAULT_PORT,
    remoteTailscale: false,          // off: nothing outside this network reaches the listener, and the address check refuses Tailscale's ranges (REMOTE.md §5.6)
    notifications: { ...NOTIFICATION_DEFAULTS },   // all three events on, badge on, Glass / Tink (§5.8b)
    agentsView: 'graph',             // the Agents tab opens on the phase graph (DESIGN §6.1 "Agents view styles")
    graphMouseWheel: 'zoom',         // a plain mouse-wheel notch zooms the Agents graph; a trackpad still pans (DESIGN §6.1 Zoom)
    agentPageSnapshots: true,        // WebFetch monitors show MuxCode's own picture of the page (§5.8f, DESIGN §6.1)
    computerControl: false,          // computer control is off until the owner turns it on in Settings (§5.21)
    computerNewSessions: false,      // and off per session by default, even then (owner decision 5)
    computerSetupDone: false,        // the helper, its Screen Recording grant and a test screenshot, done once (§5.21 setup)
  };
}

/**
 * One Settings › Notifications group, field by field over `defaults`. A bad switch or an unknown sound name falls back rather than
 * failing the whole settings file, and an unknown sound never becomes silence: `null` is the only way to silence a family.
 */
function migrateNotifications(raw: unknown, defaults: NotificationSettings): NotificationSettings {
  const out: NotificationSettings = { ...NOTIFICATION_DEFAULTS, ...defaults };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.approvals === 'boolean') out.approvals = r.approvals;
  if (typeof r.turns === 'boolean') out.turns = r.turns;
  if (typeof r.limits === 'boolean') out.limits = r.limits;
  if (typeof r.badge === 'boolean') out.badge = r.badge;
  if (r.needsYouSound === null || isSystemSound(r.needsYouSound)) out.needsYouSound = r.needsYouSound;
  else if ('needsYouSound' in r) out.needsYouSound = DEFAULT_NEEDS_YOU_SOUND;
  if (r.doneSound === null || isSystemSound(r.doneSound)) out.doneSound = r.doneSound;
  else if ('doneSound' in r) out.doneSound = DEFAULT_DONE_SOUND;
  return out;
}

/**
 * Merges a raw settings.json object over `defaults`, keeping only known keys with the right type (unknown keys and bad values
 * fall back to the default; path settings must be absolute). Non-objects yield the defaults. `app.updateSettings` runs
 * `migrateSettings({ ...current, ...patch }, defaults)` so a patch is validated the same way (a key set to undefined clears it).
 */
export function migrateSettings(raw: unknown, defaults: AppSettings): AppSettings {
  const out: AppSettings = { ...defaults, reposRoots: [...defaults.reposRoots], notifications: { ...NOTIFICATION_DEFAULTS, ...defaults.notifications } };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== '';
  // Paths must be absolute: a relative or `~` path would resolve against the process cwd, and a config dir built from it
  // would not be the exact absolute string the CLI hashes (ARCHITECTURE §0 rule 2, TF 1.3).
  const absPath = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/') && !v.includes('\0');
  const bool = (v: unknown): v is boolean => typeof v === 'boolean';
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

  if (bool(r.onboardingComplete)) out.onboardingComplete = r.onboardingComplete;
  if (r.claudeBinary === 'bundled' || r.claudeBinary === 'system' || r.claudeBinary === 'custom') out.claudeBinary = r.claudeBinary;
  if (absPath(r.customBinaryPath)) out.customBinaryPath = r.customBinaryPath;
  if (num(r.idlePollMinutes) && r.idlePollMinutes > 0) out.idlePollMinutes = r.idlePollMinutes;
  if (num(r.warnThresholdPct) && r.warnThresholdPct > 0 && r.warnThresholdPct <= 100) out.warnThresholdPct = r.warnThresholdPct;
  if (bool(r.confirmCrossOrgSwitch)) out.confirmCrossOrgSwitch = r.confirmCrossOrgSwitch;
  if (r.theme === 'system' || r.theme === 'light' || r.theme === 'dark') out.theme = r.theme;
  // Snapped, not merely range-checked: a hand-edited 3 becomes 1.5 and 'big'/NaN fall back, so the app can never launch at a
  // size nothing was designed for (docs/ARCHITECTURE.md §5.1c).
  if (num(r.uiScale)) out.uiScale = nearestZoomStep(r.uiScale);
  if (absPath(r.newAccountDirPrefix)) out.newAccountDirPrefix = r.newAccountDirPrefix;
  // Only default|acceptEdits|plan|auto are valid defaults for new sessions (research §Enum: bypassPermissions & dontAsk are not).
  if (isDefaultableMode(r.defaultPermissionMode)) out.defaultPermissionMode = r.defaultPermissionMode;
  if (bool(r.allowBypassPermissions)) out.allowBypassPermissions = r.allowBypassPermissions;
  if (bool(r.bypassConfirmed)) out.bypassConfirmed = r.bypassConfirmed;
  if (nonEmpty(r.defaultAccountId)) out.defaultAccountId = r.defaultAccountId;
  if (absPath(r.worktreesRoot)) out.worktreesRoot = r.worktreesRoot;
  if (Array.isArray(r.reposRoots) && r.reposRoots.every(absPath)) out.reposRoots = [...r.reposRoots];
  if (bool(r.rightPanelOpen)) out.rightPanelOpen = r.rightPanelOpen;
  if (bool(r.offerShellAliases)) out.offerShellAliases = r.offerShellAliases;
  if (r.defaultEffort === null || isEffortLevel(r.defaultEffort)) out.defaultEffort = r.defaultEffort;
  if (bool(r.claudeInChrome)) out.claudeInChrome = r.claudeInChrome;
  if (typeof r.defaultBrowserProfileId === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(r.defaultBrowserProfileId)) out.defaultBrowserProfileId = r.defaultBrowserProfileId;
  if (bool(r.remoteEnabled)) out.remoteEnabled = r.remoteEnabled;
  if (bool(r.remoteTailscale)) out.remoteTailscale = r.remoteTailscale;
  // Never a privileged port: a listener below 1024 would need root, and REMOTE.md §2.2 rules the whole range out.
  if (num(r.remotePort) && Number.isInteger(r.remotePort) && r.remotePort >= 1024 && r.remotePort <= 65535) out.remotePort = r.remotePort;
  out.notifications = migrateNotifications(r.notifications, defaults.notifications ?? NOTIFICATION_DEFAULTS);
  if (r.agentsView === 'graph' || r.agentsView === 'office' || r.agentsView === 'list') out.agentsView = r.agentsView;
  if (r.graphMouseWheel === 'zoom' || r.graphMouseWheel === 'scroll') out.graphMouseWheel = r.graphMouseWheel;
  if (bool(r.agentPageSnapshots)) out.agentPageSnapshots = r.agentPageSnapshots;
  if (bool(r.computerControl)) out.computerControl = r.computerControl;
  if (bool(r.computerNewSessions)) out.computerNewSessions = r.computerNewSessions;
  if (bool(r.computerSetupDone)) out.computerSetupDone = r.computerSetupDone;
  // Grok (§2e): never defaulted, so a settings.json without them stays as it was; each kept only when valid.
  if (r.grokBinary === 'system' || r.grokBinary === 'custom') out.grokBinary = r.grokBinary;
  if (absPath(r.customGrokBinaryPath)) out.customGrokBinaryPath = r.customGrokBinaryPath;
  if (absPath(r.newGrokAccountDirPrefix)) out.newGrokAccountDirPrefix = r.newGrokAccountDirPrefix;
  // Copilot (§2e): never defaulted, so a settings.json without them stays as it was; each kept only when valid.
  if (r.copilotBinary === 'system' || r.copilotBinary === 'custom') out.copilotBinary = r.copilotBinary;
  if (absPath(r.customCopilotBinaryPath)) out.customCopilotBinaryPath = r.customCopilotBinaryPath;
  if (absPath(r.newCopilotAccountDirPrefix)) out.newCopilotAccountDirPrefix = r.newCopilotAccountDirPrefix;
  // Codex (§2e): never defaulted, so a settings.json without them stays as it was; each kept only when valid.
  if (r.codexBinary === 'system' || r.codexBinary === 'custom') out.codexBinary = r.codexBinary;
  if (absPath(r.customCodexBinaryPath)) out.customCodexBinaryPath = r.customCodexBinaryPath;
  if (absPath(r.newCodexAccountDirPrefix)) out.newCodexAccountDirPrefix = r.newCodexAccountDirPrefix;
  return out;
}
