// Computer control in the mock backend (plan §6, ARCHITECTURE §5.21): the `computer` IPC group, `conversations.setComputer`, and the
// answers to a computer card, over placeholder apps. `?computer=<variant>` (lib/api.ts) picks the state dev:web and the gallery open in,
// so every surface can be seen without a helper:
//
//   off           not set up, switched off (Settings shows Set up…; the chip is the muted "Computer")
//   setup         the same, for walking the three setup steps (the helper "starts", Screen Recording "turns on" 1.5 s after asking)
//   idle          (default) set up and on; "Import from calendar" has computer control on, nothing granted yet
//   card          a card waiting: Claude asks to see Preview
//   card-click    a card waiting: Claude asks to click in Figma; the helper has no Accessibility yet, so the card offers the button
//   card-browser  a card waiting: Safari (browsers stop at See)
//   card-terminal a card waiting: Terminal (terminals stop at Click; the shell warning)
//   card-finance  a card waiting: a finance app, with the owner's warning
//   viewing       Claude can see Preview and Calendar (screenshots only)
//   controlling   Claude clicks in Figma and sees Preview and Calendar; it holds the lock (the helper holds Accessibility)
//   paused        the same, an action held while the owner uses Notes
//   missing       a build without the helper (the chip is hidden, Settings says so)
//
// Placeholder apps, team ids and hashes only.

import type { MuxApi } from '@shared/ipc';
import type { Conversation, LiveSessionState, PermissionRequest, AppSettings } from '@shared/models';
import {
  appPolicy, COMPUTER_GRANT_SUGGESTION, levelAtLeast, neverReason,
  type AppRef, type ComputerAccessRequest, type ComputerApp, type ComputerAuditEntry, type ComputerGrant, type ComputerGrantSuggestion,
  type ComputerLevel, type ComputerRule, type ComputerSessionState, type ComputerState,
} from '@shared/computer';
import { canonicalJson } from '@shared/permissions';
import { WARNING_TEXT, cardTitle } from '../lib/computer';
import { mockAppIcon } from './computerIcons';
import type { MockContext } from './context';

export const COMPUTER_MOCK_VARIANTS = [
  'off', 'setup', 'halfway', 'idle', 'card', 'card-click', 'card-browser', 'card-terminal', 'card-finance', 'viewing', 'controlling', 'paused',
  'missing',
] as const;
export type ComputerMockVariant = (typeof COMPUTER_MOCK_VARIANTS)[number];
export const isComputerMockVariant = (s: string): s is ComputerMockVariant => (COMPUTER_MOCK_VARIANTS as readonly string[]).includes(s);

/** The session the mock's computer control happens in (the samples' "Import from calendar", account claude). */
export const MOCK_COMPUTER_CONVERSATION_ID = 'conv-calendar-import';

const MIN = 60_000;
/** The helper bundle's size as main reads it from the payload's manifest (`helper.bytes`). */
const MOCK_HELPER_BYTES = 4_213_000;
/** Where main installs the release helper: an app of its own, never inside MuxCode.app (TF 5.17). */
export const MOCK_HELPER_LOCATION = '~/Applications/MuxCode Computer Helper.app';
const TEAM = 'EXAMPLETM1';
const app = (bundleId: string, name: string, teamId: string | null = null, extra: Partial<AppRef> = {}): AppRef => ({
  bundleId, name, teamId, platform: teamId === null, signed: true, ...extra,
});
export const MOCK_APPS = {
  preview: app('com.apple.Preview', 'Preview'),
  calendar: app('com.apple.iCal', 'Calendar'),
  notes: app('com.apple.Notes', 'Notes'),
  figma: app('com.figma.Desktop', 'Figma', TEAM),
  finder: app('com.apple.finder', 'Finder'),
  safari: app('com.apple.Safari', 'Safari'),
  terminal: app('com.apple.Terminal', 'Terminal'),
  simulator: app('com.apple.iphonesimulator', 'Simulator'),
  ledgerline: app('com.example.Ledgerline', 'Ledgerline', 'EXAMPLETM2'),
  onepassword: app('com.1password.1password', '1Password', 'EXAMPLETM3'),
  settings: app('com.apple.systempreferences', 'System Settings'),
  mail: app('com.apple.mail', 'Mail'),
  messages: app('com.apple.MobileSMS', 'Messages'),
  textedit: app('com.apple.TextEdit', 'TextEdit'),
} as const;
const CATEGORY: Readonly<Record<string, string>> = { 'com.example.Ledgerline': 'public.app-category.finance' };

export interface ComputerMockData {
  state: ComputerState;
  rules: ComputerRule[];
  audit: ComputerAuditEntry[];
}

const OWNER_NEVER = (rules: readonly ComputerRule[]) => new Set(rules.filter((r) => r.mode === 'never').map((r) => r.app.bundleId));

function mockApps(rules: readonly ComputerRule[]): ComputerApp[] {
  const running = new Set(['preview', 'calendar', 'notes', 'figma', 'finder', 'safari', 'terminal', 'ledgerline', 'onepassword', 'textedit']);
  return (Object.entries(MOCK_APPS) as [string, AppRef][]).map(([key, a]) => ({
    app: a,
    running: running.has(key),
    active: key === 'figma',
    policy: appPolicy(a.bundleId, CATEGORY[a.bundleId] ?? null, OWNER_NEVER(rules)),
    rule: rules.find((r) => r.app.bundleId === a.bundleId),
  }));
}

/** A computer card as main raises it (plan §5.1): options up to the default ceiling and what this build does (main's MAX_LEVEL: click). */
export function mockComputerRequest(requestId: string, a: AppRef, asked: ComputerLevel, reason: string, t0: number): PermissionRequest {
  const policy = appPolicy(a.bundleId, CATEGORY[a.bundleId] ?? null, new Set());
  const options: ComputerLevel[] = (['see', 'click'] as ComputerLevel[]).filter((l) => !policy.ceiling || levelAtLeast(policy.ceiling.level, l));
  const computer: ComputerAccessRequest = {
    app: a, asked, options, ceiling: policy.ceiling, reason,
    warnings: policy.warning ? [WARNING_TEXT[policy.warning]] : [],
  };
  const suggestions: ComputerGrantSuggestion[] = options.map((level) => ({
    type: COMPUTER_GRANT_SUGGESTION, bundleId: a.bundleId, teamId: a.teamId, level, destination: 'session',
  }));
  return {
    requestId, toolName: 'mcp__muxcode-computer__request_access', displayName: 'Computer', toolUseId: `toolu_${requestId}`,
    title: cardTitle(asked, a.name),   // as main words it (22af357): by the asked level, never "control" for a look
    description: `Allow Claude to ${asked === 'see' ? 'see' : asked === 'click' ? 'click in' : 'type in'} ${a.name} for this session?`,
    input: { app: a.bundleId, level: asked, reason }, computer, suggestions, createdAt: t0 - 20_000,
  };
}

const REASONS = {
  preview: 'I need to read the Q4 berth schedule PDF the harbour office sent, to compare its October bookings with your Calendar.',
  figma: 'I need to click through the Booking flow prototype (Book a berth → Pick dates → Confirm) to read the dates each screen offers. I’ll only click the prototype’s hotspots, not edit the file.',
  safari: 'I want to check the harbour office’s booking page for the October crane slots.',
  terminal: 'I’d like to watch the import script’s output in your open Terminal window.',
  ledgerline: 'I want to read the berth-fee payments for October to match them with the bookings.',
};

const grant = (a: AppRef, level: ComputerLevel, at: number, by: ComputerGrant['by'] = 'owner'): ComputerGrant => ({ app: a, level, by, at });

/**
 * The variant's state, and what it changes in the settings, the design session and its live state. Called by createMockData after the
 * scenario, so a scenario without the session (empty, onboarding) gets the Settings half only.
 */
export function applyComputerVariant(variant: ComputerMockVariant, t0: number, settings: AppSettings, conversations: Conversation[], live: Map<string, LiveSessionState>): ComputerMockData {
  const A = MOCK_APPS;
  // halfway: the helper is installed and running, and Screen Recording is the one step left (the chip and Settings say so).
  const notSetUp = variant === 'off' || variant === 'setup' || variant === 'halfway' || variant === 'missing';
  settings.computerControl = !notSetUp;
  settings.computerNewSessions = false;
  settings.computerSetupDone = !notSetUp;

  const holding = variant === 'controlling' || variant === 'paused';
  const state: ComputerState = notSetUp
    ? {
        included: variant !== 'missing', enabled: false, setupDone: false,
        // Main reads the bundle's size whether or not the helper runs; a build without one has none.
        helper: variant === 'missing' ? { phase: 'off', error: 'Build the dev helper: `npm run helper:dev`' }
          : variant === 'halfway' ? { phase: 'ready', version: '0.1.0', build: 'release', peerRefusals: 0, bytes: MOCK_HELPER_BYTES, location: MOCK_HELPER_LOCATION, install: 'current' }
          : { phase: 'off', build: 'release', bytes: MOCK_HELPER_BYTES, location: MOCK_HELPER_LOCATION, install: 'missing' },
        screenRecording: variant === 'halfway' ? 'denied' : 'unknown', accessibility: variant === 'halfway' ? 'denied' : 'unknown',
        // Main reads its own fuses whether or not the helper runs: closed in a packaged build, open in a dev one (the 'missing' variant).
        muxcodeHolds: { screen: false, accessibility: false }, fuses: variant === 'missing' ? 'open' : 'closed',
      }
    : {
        included: true, enabled: true, setupDone: true,
        helper: { phase: 'ready', version: '0.1.0', build: 'release', peerRefusals: 0, bytes: MOCK_HELPER_BYTES, location: MOCK_HELPER_LOCATION, install: 'current' },
        screenRecording: 'granted', accessibility: holding ? 'granted' : 'denied',
        // What stands in the way of a click (main's `click`): the helper's Accessibility, until the owner grants it.
        postEvents: holding ? 'granted' : 'denied', click: holding ? 'ready' : 'accessibility',
        muxcodeHolds: { screen: false, accessibility: false }, fuses: 'closed',
        lock: holding ? { conversationId: MOCK_COMPUTER_CONVERSATION_ID, since: t0 - 4 * MIN } : undefined,
      };

  const rules: ComputerRule[] = notSetUp ? [] : [
    { app: A.calendar, mode: 'allow', level: 'see' },
    { app: A.simulator, mode: 'allow', level: 'type' },
    { app: A.ledgerline, mode: 'allow', level: 'see' },
    { app: A.mail, mode: 'never' },
    { app: A.messages, mode: 'never' },
  ];

  const audit: ComputerAuditEntry[] = notSetUp ? [] : [
    { ts: t0 - 2 * MIN, conversationId: MOCK_COMPUTER_CONVERSATION_ID, accountId: 'acc-claude', tool: 'screenshot', app: A.preview, level: 'see', outcome: 'screenshot', detail: 'Screenshot 3 of Preview', sha256: '9c1e04d7a2b95f3e61c08a7d4e2f1b3c6d8a9e0f1a2b3c4d5e6f708192a34b07' },
    { ts: t0 - 2 * MIN - 13_000, conversationId: MOCK_COMPUTER_CONVERSATION_ID, accountId: 'acc-claude', tool: 'request_access', app: A.preview, level: 'see', outcome: 'granted', detail: 'View only · by you, at this Mac' },
    { ts: t0 - 3 * MIN, conversationId: MOCK_COMPUTER_CONVERSATION_ID, accountId: 'acc-claude', tool: 'request_access', app: A.onepassword, outcome: 'refused', detail: 'Never: password managers' },
    { ts: t0 - 44 * MIN, conversationId: 'conv-repeat-rules', accountId: 'acc-claude', tool: 'screenshot', app: A.ledgerline, level: 'see', outcome: 'screenshot', detail: 'Screenshot 1 of Ledgerline', sha256: '5be0aa91c3d2e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9', warning: 'finance' },
    { ts: t0 - 44 * MIN - 9000, conversationId: 'conv-repeat-rules', accountId: 'acc-claude', tool: 'request_access', app: A.ledgerline, level: 'see', outcome: 'granted', detail: 'View only · by your rule', warning: 'finance' },
    { ts: t0 - 70 * MIN, conversationId: 'conv-token-sweep', accountId: 'acc-work', outcome: 'stopped', detail: 'By you · the Stop bar' },
  ];

  const conv = conversations.find((c) => c.id === MOCK_COMPUTER_CONVERSATION_ID);
  const base = live.get(MOCK_COMPUTER_CONVERSATION_ID);
  if (conv && base && !notSetUp) {
    conv.computer = true;
    const idle: ComputerSessionState = { connected: true, grants: [], phase: 'idle', holdsLock: false, actions: 0 };
    let computer: ComputerSessionState = idle;
    let pendingPermissions: PermissionRequest[] = [];
    switch (variant) {
      case 'card': pendingPermissions = [mockComputerRequest('computer-preview', A.preview, 'see', REASONS.preview, t0)]; break;
      case 'card-click': pendingPermissions = [mockComputerRequest('computer-figma', A.figma, 'click', REASONS.figma, t0)]; break;
      case 'card-browser': pendingPermissions = [mockComputerRequest('computer-safari', A.safari, 'see', REASONS.safari, t0)]; break;
      case 'card-terminal': pendingPermissions = [mockComputerRequest('computer-terminal', A.terminal, 'click', REASONS.terminal, t0)]; break;
      case 'card-finance': pendingPermissions = [mockComputerRequest('computer-ledgerline', A.ledgerline, 'see', REASONS.ledgerline, t0)]; break;
      case 'viewing':
        computer = {
          connected: true, phase: 'viewing', holdsLock: false, actions: 5, since: t0 - 3 * MIN, action: 'Taking a screenshot of Preview',
          grants: [grant(A.preview, 'see', t0 - 3 * MIN), grant(A.calendar, 'see', t0 - 6 * MIN, 'rule')],
        };
        break;
      case 'controlling':
      case 'paused':
        computer = {
          connected: true, phase: variant, holdsLock: true, actions: 18, since: t0 - 4 * MIN,
          action: 'Clicking “Continue” in Figma',
          grants: [grant(A.figma, 'click', t0 - 2 * MIN), grant(A.preview, 'see', t0 - 5 * MIN), grant(A.calendar, 'see', t0 - 6 * MIN, 'rule')],
          refused: [{ app: A.onepassword, reason: 'passwords' }],
        };
        break;
      default: break;
    }
    const running = variant === 'viewing' || holding;
    live.set(MOCK_COMPUTER_CONVERSATION_ID, {
      ...base, computer, pendingPermissions,
      phase: pendingPermissions.length ? 'requires_action' : running ? 'running' : base.phase,
    });
  }
  return { state, rules, audit };
}

// ---------------------------------------------------------------------------------------------------------------- the group

/** A test capture: a Notes-like window on a transparent background (the stripes behind it are what was left out). */
function testCaptureSvg(name: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1372" height="887" viewBox="0 0 1372 887">
<g transform="translate(250 150)"><rect width="880" height="590" rx="14" fill="#1e1e1e"/><rect width="880" height="52" rx="14" fill="#2a2a2a"/><rect y="38" width="880" height="14" fill="#2a2a2a"/>
<circle cx="26" cy="26" r="8" fill="#ff5f57"/><circle cx="52" cy="26" r="8" fill="#febc2e"/><circle cx="78" cy="26" r="8" fill="#28c840"/>
<rect y="52" width="220" height="538" fill="#252525"/><rect x="220" y="52" width="1" height="538" fill="#333"/>
<text x="260" y="118" font-family="-apple-system, Helvetica, sans-serif" font-size="30" font-weight="700" fill="#ededed">Harbour office call</text>
<text x="260" y="160" font-family="-apple-system, Helvetica, sans-serif" font-size="19" fill="#d0d0d0">Confirm the 14 Oct booking for Marlin on B2.</text>
<text x="260" y="192" font-family="-apple-system, Helvetica, sans-serif" font-size="19" fill="#d0d0d0">Ask about the Oct 22 crane slot.</text>
<text x="30" y="96" font-family="-apple-system, Helvetica, sans-serif" font-size="16" fill="#9a9a9a">${name}</text></g></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export interface ComputerMock {
  computer: MuxApi['computer'];
  setComputer: MuxApi['conversations']['setComputer'];
  /** conversations.respondPermission for a computer card (mockMux routes it here): like main, it never reaches the CLI. */
  respondPermission(conversationId: string, request: PermissionRequest, decision: Parameters<MuxApi['conversations']['respondPermission']>[2]): Promise<void>;
}

export function createComputerMock(ctx: MockContext): ComputerMock {
  const d = ctx.data.computer;
  const emitState = () => ctx.emit({ type: 'computer.state', state: structuredClone(d.state) });
  const setState = (patch: Partial<ComputerState>) => {
    d.state = { ...d.state, ...patch };
    emitState();
  };
  const liveComputer = (conversationId: string) => ctx.data.live.get(conversationId)?.computer;
  const setComputerLive = (conversationId: string, computer: ComputerSessionState | undefined) => {
    const c = ctx.findConversation(conversationId);
    ctx.setLive({ ...ctx.liveState(c), computer });
  };
  const idleOf = (s: ComputerSessionState): ComputerSessionState => ({ ...s, phase: 'idle', holdsLock: false, action: undefined });

  const place = { build: 'release' as const, bytes: MOCK_HELPER_BYTES, location: MOCK_HELPER_LOCATION };
  // Like main: the helper runs only from its installed copy; setup's installHelper installs it first.
  const launch = async (install: boolean) => {
    if (d.state.helper.install === 'missing' && !install) {
      setState({ helper: { phase: 'error', ...place, install: 'missing', error: `MuxCode Computer Helper isn't installed at ${MOCK_HELPER_LOCATION}. Run setup again to install it.` } });
      return ctx.reply(d.state);
    }
    setState({ helper: { phase: 'starting', ...place, install: 'current' } });
    await ctx.sleep(700);
    const accessibility = d.state.accessibility === 'unknown' ? 'denied' : d.state.accessibility;
    setState({
      included: true, helper: { phase: 'ready', version: '0.1.0', peerRefusals: 0, ...place, install: 'current' },
      screenRecording: d.state.screenRecording === 'unknown' ? 'denied' : d.state.screenRecording, accessibility,
      postEvents: accessibility, click: accessibility === 'granted' ? 'ready' : 'accessibility',
    });
    return ctx.reply(d.state);
  };
  const startHelper = () => launch(false);

  const stopOne = (conversationId: string, by: string) => {
    const s = liveComputer(conversationId);
    if (!s || s.phase === 'idle') return;
    setComputerLive(conversationId, { ...idleOf(s), grants: [], refused: undefined });
    d.audit.unshift({ ts: ctx.now(), conversationId, outcome: 'stopped', detail: `By you · ${by}` });
    if (d.state.lock?.conversationId === conversationId) setState({ lock: undefined });
  };

  const computer: MuxApi['computer'] = {
    getState: () => ctx.reply(d.state),
    startHelper,
    installHelper: () => launch(true),
    removeHelper: () => {
      for (const [id] of ctx.data.live) stopOne(id, 'Settings');
      ctx.data.settings = { ...ctx.data.settings, computerControl: false, computerSetupDone: false };
      d.audit.unshift({ ts: ctx.now(), outcome: 'done', detail: 'the helper was moved to the Trash; its permissions were cleared' });
      setState({ enabled: false, setupDone: false, helper: { phase: 'off', ...place, install: 'missing' }, screenRecording: 'unknown', accessibility: 'unknown', lock: undefined });
      return ctx.reply(d.state);
    },
    restartHelper: startHelper,
    requestPermission: (kind) => {
      if (d.state.helper.phase !== 'ready') return ctx.fail('Install the helper first.');
      if (kind === 'accessibility') {
        // The owner switches MuxCode Computer Helper on under Accessibility a moment later; main then reads it and clicks can go.
        d.audit.unshift({ ts: ctx.now(), outcome: 'done', detail: 'asked macOS for Accessibility for the helper' });
        setTimeout(() => setState({ accessibility: 'granted', postEvents: 'granted', click: 'ready' }), 1500);
        return ctx.reply(d.state);
      }
      // The owner "switches the helper on" in System Settings a moment later; like main, that is setup done (the test is optional).
      setTimeout(() => {
        ctx.data.settings = { ...ctx.data.settings, computerSetupDone: true };
        d.audit.unshift({ ts: ctx.now(), outcome: 'done', detail: 'set up: the helper holds Screen Recording' });
        setState({ screenRecording: 'granted', setupDone: true });
      }, 1500);
      return ctx.reply(d.state);
    },
    testCapture: (bundleId) => {
      if (d.state.screenRecording !== 'granted') return ctx.fail('The helper doesn’t have Screen Recording yet.');
      const a = Object.values(MOCK_APPS).find((x) => x.bundleId === bundleId);
      if (!a) return ctx.fail(`No running app matches “${bundleId}”.`);
      return ctx.reply({ dataUrl: testCaptureSvg(a.name), width: 1372, height: 887, app: a, display: { w: 1512, h: 982 } });
    },
    apps: () => ctx.reply(mockApps(d.rules)),
    icons: (bundleIds) => ctx.reply(Object.fromEntries(bundleIds.map((id) => {
      const a = Object.values(MOCK_APPS).find((x) => x.bundleId === id);
      return [id, mockAppIcon(id, a?.name ?? id.split('.').pop() ?? id)];
    }))),
    rules: () => ctx.reply(d.rules),
    setRule: (a, rule) => {
      const builtIn = neverReason(a.bundleId);
      if (builtIn && builtIn !== 'owner') return ctx.fail(`${a.name} is never available`);
      if (rule?.mode === 'allow' && a.signed === false) return ctx.fail(`${a.name} isn’t signed, so a rule can’t pre-approve it`);
      d.rules = d.rules.filter((r) => r.app.bundleId !== a.bundleId || r.app.teamId !== a.teamId);
      if (rule) d.rules.push(rule.mode === 'allow' ? { app: a, mode: 'allow', level: rule.level } : { app: a, mode: 'never' });
      return ctx.reply(d.rules);
    },
    stop: (conversationId) => {
      if (conversationId) stopOne(conversationId, 'the Stop button');
      else for (const [id] of ctx.data.live) stopOne(id, 'the Stop button');
      return ctx.reply(undefined);
    },
    revokeApp: (conversationId, bundleId) => {
      const s = liveComputer(conversationId);
      if (s) {
        const grants = s.grants.filter((g) => g.app.bundleId !== bundleId);
        setComputerLive(conversationId, grants.length ? { ...s, grants } : { ...idleOf(s), grants });
        if (!grants.length && d.state.lock?.conversationId === conversationId) setState({ lock: undefined });
      }
      return ctx.reply(undefined);
    },
    auditLog: (limit = 50) => ctx.reply([...d.audit].sort((a, b) => b.ts - a.ts).slice(0, Math.min(limit, 200))),
    revealAuditLog: () => ctx.reply(undefined),
  };

  const setComputer: MuxApi['conversations']['setComputer'] = (id, on) => {
    const c = ctx.findConversation(id);
    if (on) c.computer = true;
    else delete c.computer;
    ctx.touch(c);
    const s = ctx.liveState(c);
    const running = s.pid !== undefined && s.phase !== 'closed';
    ctx.setLive({ ...s, computer: on ? { connected: running, grants: [], phase: 'idle', holdsLock: false, actions: 0 } : undefined });
    return ctx.reply(undefined);
  };

  const respondPermission: ComputerMock['respondPermission'] = (conversationId, request, decision) => {
    const req = request.computer!;
    const c = ctx.findConversation(conversationId);
    const live = ctx.liveState(c);
    const rest = live.pendingPermissions.filter((p) => p.requestId !== request.requestId);
    if (decision.behavior !== 'allow') {
      d.audit.unshift({ ts: ctx.now(), conversationId, tool: 'request_access', app: req.app, level: req.asked, outcome: 'denied', detail: 'By you, at this Mac' });
      ctx.setLive({ ...live, pendingPermissions: rest, phase: rest.length ? 'requires_action' : 'running' });
      return ctx.reply(undefined);
    }
    // Like main (plan §5.1): exactly one of the request's own grant suggestions, never a plain allow.
    const updates = decision.updatedPermissions ?? [];
    const allowed = new Set((request.suggestions ?? []).map(canonicalJson));
    const grants = updates.filter((u): u is ComputerGrantSuggestion => !!u && typeof u === 'object' && (u as { type?: unknown }).type === COMPUTER_GRANT_SUGGESTION);
    if (grants.length !== 1 || updates.length !== 1 || !allowed.has(canonicalJson(grants[0]))) return ctx.fail(`Pick what Claude may do in ${req.app.name}.`);
    const level = grants[0]!.level;
    const s = live.computer ?? { connected: true, grants: [], phase: 'idle' as const, holdsLock: false, actions: 0 };
    const next: ComputerSessionState = {
      ...s,
      grants: [...s.grants.filter((g) => g.app.bundleId !== req.app.bundleId), grant(req.app, level, ctx.now())],
      phase: level === 'see' ? 'viewing' : 'controlling',
      action: `Taking a screenshot of ${req.app.name}`,
      actions: s.actions + 1,
      since: s.since ?? ctx.now(),
    };
    ctx.setLive({ ...live, pendingPermissions: rest, phase: rest.length ? 'requires_action' : 'running', computer: next });
    d.audit.unshift({
      ts: ctx.now(), conversationId, tool: 'request_access', app: req.app, level, outcome: 'granted', detail: `${level === 'see' ? 'View only' : level === 'click' ? 'Click' : 'Full control'} · by you, at this Mac`,
      ...(req.warnings.includes(WARNING_TEXT.finance) ? { warning: 'finance' as const } : {}),
    });
    return ctx.reply(undefined);
  };

  return { computer, setComputer, respondPermission };
}
