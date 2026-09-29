// Settings › Computer control (plan §6.3, Direction B sample b-settings): the master switches and setup; who is using the Mac now; the
// helper's health in five cells (the helper, its two permissions, that MuxCode itself holds neither, and the Electron fuses); where the
// helper lives (an app of its own in ~/Applications, never inside MuxCode — TF 5.17) with Remove the helper; standing rules app by app;
// what Claude can never touch; and the local activity log, where typed text and screenshots are only ever hashes.
//
// Everything about the helper and macOS comes from `computer.state` (computerStore); rules, apps and the log are read when the section
// shows and again after each change. The owner's decisions apply: a rule or bypass can allow any level of any app that isn't never-listed
// (the default ceilings only shape what a card offers), finance apps carry a warning instead of being blocked, and double Esc stops
// Claude only once the helper can watch the keyboard.

import {
  Ban, Check, CircleAlert, CircleCheck, CircleDashed, Command, FolderOpen, Hash, KeyRound, Lock, Monitor, Package, PanelTop, Plus, ScrollText,
  Settings as SettingsIcon, ShieldAlert, ShieldCheck, Square, TextCursorInput, TriangleAlert, type LucideIcon,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  COMPUTER_LEVELS, levelAtLeast,
  type AppRef, type ComputerApp, type ComputerAuditEntry, type ComputerLevel, type ComputerRule, type ComputerState, type HelperInstallState,
  type NeverReason,
} from '@shared/computer';
import type { AppSettings } from '@shared/models';
import { api, errorMessage } from '../../lib/api';
import {
  AVAILABLE_LEVELS, CLICK_BLOCKER_TEXT, HELPER_NAME, NEVER_LABEL, NEVER_ROWS, OUTCOME_WORD, RULE_LABEL, SETUP_LEFT_TEXT, WARNING_TEXT,
  ceilingRowNote, clickBlocker, clockTime, ruleChoice, ruleInput, setupButtonLabel, setupLeft, shortHash, type RuleChoice,
} from '../../lib/computer';
import { cn } from '../../lib/cn';
import { plural } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useComputerState, useComputerStore } from '../../state/computerStore';
import { useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { GrantAccessibilityButton } from '../computer/AccessibilityAction';
import { AppIcon } from '../computer/AppIcon';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { Dialog } from '../ui/Dialog';
import { SectionLabel } from '../ui/SectionLabel';
import { Select, type SelectOption } from '../ui/Select';
import { Spinner } from '../ui/Spinner';

export const COMPUTER_SECTION_ID = 'settings-computer-control';

const fail = (message: string, err: unknown) => useAppStore.getState().pushNotice({ level: 'error', message, detail: errorMessage(err) });

export function ComputerControlSection({ settings }: { settings: AppSettings }) {
  const state = useComputerState();
  const updateSettings = useAppStore((s) => s.updateSettings);
  const navigate = useUiStore((s) => s.navigate);
  const [rules, setRules] = useState<ComputerRule[]>();
  const [apps, setApps] = useState<ComputerApp[]>();
  const [log, setLog] = useState<ComputerAuditEntry[]>();

  const refresh = useCallback(async () => {
    try {
      const [r, a, l] = await Promise.all([api.computer.rules(), api.computer.apps(), api.computer.auditLog(50)]);
      setRules(r);
      setApps(a);
      setLog(l);
    } catch (err) {
      setRules((x) => x ?? []);
      setApps((x) => x ?? []);
      setLog((x) => x ?? []);
      fail("Couldn't read computer control's rules", err);
    }
  }, []);
  const included = !!state?.included;
  useEffect(() => {
    if (included) void refresh();
  }, [included, refresh]);
  // A stop, a grant or a refusal is written to the log: read it again when the state moves (a lock taken or given back, the helper).
  const lockKey = `${state?.lock?.conversationId ?? ''}:${state?.helper.phase ?? ''}`;
  useEffect(() => {
    if (!included) return;
    api.computer.auditLog(50).then(setLog, () => {});
  }, [included, lockKey]);

  const setRule = async (app: AppRef, choice: RuleChoice) => {
    try {
      setRules(await api.computer.setRule(app, ruleInput(choice)));
      setApps(await api.computer.apps());
    } catch (err) {
      fail(`Couldn't change the rule for ${app.name}`, err);
    }
  };

  // Main's word, as the chip reads it: main records setup as done itself the moment the helper holds Screen Recording, and it doesn't
  // push settings to the renderer, so the renderer's copy of computerSetupDone can lag.
  const setupDone = !!state?.setupDone;
  // Exactly what is left of setup (lib/computer.ts setupLeft).
  const left = setupLeft(state);

  return (
    <section aria-labelledby={COMPUTER_SECTION_ID} className="flex scroll-mt-6 flex-col gap-2" id={`${COMPUTER_SECTION_ID}-section`} data-testid="computer-settings">
      <SectionLabel as="h2" id={COMPUTER_SECTION_ID} className="px-0.5">Computer control</SectionLabel>
      <p className="-mt-1 px-0.5 text-[12px] leading-relaxed text-text-2">
        What Claude may see and do in other apps on this Mac, app by app. This version of MuxCode lets Claude take screenshots of and click
        in the apps you allow; typing comes later.
      </p>

      {!state ? (
        <div className="rounded-[11px] border border-border bg-surface px-4 py-3.5 text-[12px] text-text-3"><Spinner size={12} className="mr-2 inline" />Checking computer control…</div>
      ) : !state.included ? (
        <div className="flex items-start gap-3 rounded-[11px] border border-border bg-surface px-4 py-3.5" data-testid="computer-not-included">
          <Monitor size={16} aria-hidden className="mt-0.5 shrink-0 text-text-3" />
          <div className="text-[12px] leading-relaxed text-text-2">
            <div className="text-[13px] font-medium text-text">Computer control isn’t included in this build</div>
            {state.helper.error && <p className="selectable mt-0.5 font-mono text-[11.5px] break-words text-text-3">{state.helper.error}</p>}
          </div>
        </div>
      ) : (
        <>
          <div className={cn('overflow-hidden rounded-[11px] border bg-surface', state.lock ? 'border-[color-mix(in_srgb,var(--mux-primary)_45%,transparent)]' : 'border-border')}>
            <LockRow state={state} />
            <div className="divide-y divide-border-soft">
              <div className="flex flex-wrap items-start gap-x-6 gap-y-3 px-4 py-3.5">
                <div className="min-w-[240px] flex-1" data-testid="computer-master-switch">
                  <Switch
                    label="Let Claude use apps on this Mac"
                    description={left === 'none'
                      ? 'Sessions with computer control on can ask to see an app. Claude asks every time, unless a rule below says otherwise.'
                      : left === 'install'
                        ? 'Set it up first: install the helper and give it Screen Recording. A test screenshot is optional.'
                        : SETUP_LEFT_TEXT[left]}
                    checked={settings.computerControl === true && setupDone}
                    disabled={!setupDone}
                    onCheckedChange={(v) => void updateSettings({ computerControl: v })}
                  />
                </div>
                <Button
                  size="sm"
                  variant={setupDone ? 'secondary' : 'primary'}
                  icon={setupDone ? undefined : Monitor}
                  data-testid="computer-setup-button"
                  onClick={() => navigate({ name: 'computerSetup' })}
                >
                  {setupDone ? 'Run setup again' : setupButtonLabel(left, false)}
                </Button>
              </div>
              <div className="px-4 py-3.5" data-testid="computer-new-sessions-switch">
                <Switch
                  label="Turn on for new sessions"
                  description="New sessions start with computer control on. You can switch it for one session from its toolbar."
                  checked={settings.computerNewSessions === true}
                  disabled={!setupDone || settings.computerControl !== true}
                  onCheckedChange={(v) => void updateSettings({ computerNewSessions: v })}
                />
              </div>
              <StatusGrid state={state} />
              <HelperLocation state={state} />
              <StopNote state={state} />
            </div>
          </div>

          <AppsTable rules={rules} apps={apps} onRule={setRule} onAdd={() => void refresh()} />
          <NeverCard rules={rules} onRemove={(app) => void setRule(app, 'ask')} />
          <ActivityLog log={log} />
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------- who has the Mac

function LockRow({ state }: { state: ComputerState }) {
  const summaries = useProjectsStore((s) => s.summaries);
  const accounts = useAccountsStore((s) => s.accounts);
  const stopping = useComputerStore((s) => !!s.busy.stop);
  const lock = state.lock;
  if (!lock) return null;
  const summary = summaries.find((s) => s.conversation.id === lock.conversationId);
  const account = accounts.find((a) => a.id === summary?.accountId);
  const actions = summary?.live?.computer?.actions;
  return (
    <div className="flex items-center gap-3.5 bg-[color-mix(in_srgb,var(--mux-primary)_7%,var(--mux-surface))] px-4 py-3.5" data-testid="computer-lock-card">
      <span aria-hidden className="inline-flex size-10 shrink-0 items-center justify-center rounded-[11px] bg-primary-soft text-primary shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-primary)_45%,transparent)] light:text-primary-text">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M12 6v12M17.2 9l-10.4 6M6.8 9l10.4 6" /></svg>
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-semibold text-text">{summary?.conversation.title ?? 'A session'} is controlling your Mac</div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12px] text-text-2">
          {account && <AccountMonogram account={account} size={16} decorative />}
          {account && <span className="font-mono text-[11px]">{account.alias}</span>}
          <span>· since {clockTime(lock.since).slice(0, 5)}</span>
          {actions !== undefined && <span>· {plural(actions, 'action')}</span>}
          <span>· the only session that can, across all {plural(accounts.length, 'account')}</span>
        </div>
      </div>
      <button
        type="button"
        data-testid="computer-lock-stop"
        disabled={stopping}
        onClick={() => void useComputerStore.getState().stop(lock.conversationId)}
        className="inline-flex h-10 shrink-0 items-center gap-2 rounded-[10px] bg-error px-4 text-[14px] font-bold text-on-primary transition-[filter] duration-150 hover:brightness-110 disabled:opacity-60 light:text-white"
      >
        <Square size={10} fill="currentColor" strokeWidth={0} aria-hidden />
        Stop
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- the five cells

type Tone = 'ok' | 'warn' | 'error' | 'neutral' | 'busy';

function Cell({ tone, icon, title, detail, testId, className }: {
  tone: Tone; icon?: LucideIcon; title: string; detail: ReactNode; testId: string; className?: string;
}) {
  const Icon = icon ?? (tone === 'ok' ? CircleCheck : tone === 'error' ? CircleAlert : tone === 'warn' ? TriangleAlert : CircleDashed);
  return (
    <div className={cn('flex items-start gap-2.5 px-4 py-3', className)} data-testid={testId} data-tone={tone}>
      {tone === 'busy' ? <Spinner size={16} className="mt-px text-text-3" /> : (
        <Icon
          size={16}
          aria-hidden
          className={cn('mt-px shrink-0', tone === 'ok' ? 'text-success' : tone === 'error' ? 'text-error' : tone === 'warn' ? 'text-warning' : 'text-text-3')}
        />
      )}
      <div className="min-w-0">
        <div className={cn('text-[12.5px] font-semibold', tone === 'error' ? 'text-error-text' : 'text-text')}>{title}</div>
        <div className="mt-0.5 text-[11px] leading-[1.4] text-text-3">{detail}</div>
      </div>
    </div>
  );
}

function helperCell(state: ComputerState): { tone: Tone; title: string; detail: string } {
  const h = state.helper;
  switch (h.phase) {
    case 'ready':
      if (h.fake) return { tone: 'ok', title: 'Helper running', detail: 'Test helper' };
      return {
        tone: 'ok', title: 'Helper running',
        detail: h.build === 'dev' ? `MuxCode Computer Helper (Dev) ${h.version ?? ''}, dev build`.replace('  ', ' ') : `MuxCode Computer Helper ${h.version ?? ''}, signed`.replace(' ,', ','),
      };
    case 'starting': return { tone: 'busy', title: 'Helper starting…', detail: 'Checking it is MuxCode’s own helper' };
    case 'error': return { tone: 'error', title: 'Helper stopped', detail: h.error ?? 'It failed to start.' };
    default: return { tone: 'neutral', title: 'Helper not running', detail: state.setupDone ? 'It starts when a session needs it' : 'Installed during setup' };
  }
}

/**
 * The helper's Accessibility (Phase C: clicking needs it; setup does not): granted to the helper; or not yet, with the one button that asks
 * macOS for it — for MuxCode Computer Helper, never MuxCode; or what else stands in the way of a click (an older helper, this MuxCode's
 * fuses), in its sentence and with no button, as the card and setup say it (ARCHITECTURE §5.21). Known only while the helper runs.
 */
function accessibilityCell(state: ComputerState): { tone: Tone; detail: string; grant?: boolean } {
  const blocker = clickBlocker(state);
  if (blocker === 'accessibility') {
    return state.accessibility === 'granted'
      ? { tone: 'warn', detail: 'Granted, but macOS doesn’t let the helper click yet', grant: true }
      : { tone: 'warn', detail: 'Not granted: Claude can look but not click', grant: true };
  }
  // Before Accessibility is looked at (guard.ts clickReadiness): whatever it reads, Claude can't click, and granting it changes nothing.
  if (blocker === 'helper' || blocker === 'fuses') return { tone: 'warn', detail: CLICK_BLOCKER_TEXT[blocker] };
  if (state.accessibility === 'granted') return { tone: 'ok', detail: 'Granted to the helper: Claude can click in the apps you allow' };
  if (state.helper.phase !== 'ready') return { tone: 'neutral', detail: 'Needed to click; known once the helper runs' };
  return { tone: 'warn', detail: 'Not granted: Claude can look but not click', grant: true };
}

function StatusGrid({ state }: { state: ComputerState }) {
  const helper = helperCell(state);
  const holds = state.muxcodeHolds;
  const heldNames = [holds.screen && 'Screen Recording', holds.accessibility && 'Accessibility'].filter(Boolean) as string[];
  const screen: [Tone, string, string] = state.screenRecording === 'granted' ? ['ok', 'Screen Recording', 'Granted to the helper']
    : state.screenRecording === 'denied' ? ['warn', 'Screen Recording', 'Not granted yet: Claude can’t see any app']
    : ['neutral', 'Screen Recording', 'Known once the helper runs'];
  const access = accessibilityCell(state);
  const refusals = state.helper.peerRefusals ?? 0;
  // A packaged MuxCode clicks only on its OWN reading of its fuses (guard.ts fusesAllowInput); `state.fuses` also takes the helper's
  // (fuses.ts combineFuses). Its own read failing while the helper's reads closed is not "closed" here: it is what main couldn't read.
  const fuses = clickBlocker(state) === 'fuses' && state.fuses === 'closed' ? 'unknown' : state.fuses;
  return (
    <div className="grid grid-cols-3" data-testid="computer-status">
      <Cell tone={helper.tone} title={helper.title} detail={helper.detail} testId="computer-status-helper" />
      <Cell tone={screen[0]} title={screen[1]} detail={screen[2]} testId="computer-status-screen" className="border-l border-border-soft" />
      <Cell tone={access.tone} title="Accessibility" detail={access.detail} testId="computer-status-accessibility" className="border-l border-border-soft" />
      {access.grant && (
        // The one way to give the helper Accessibility from here: a row of its own under the permissions, never MuxCode's.
        <div className="col-span-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border-soft bg-warning-soft px-4 py-2.5" data-testid="computer-accessibility-action">
          <p className="min-w-[260px] flex-1 text-[11.5px] leading-[1.45] text-text-2">
            Grant it to <b className="font-semibold text-text">{HELPER_NAME}</b> — never to MuxCode. macOS asks, then opens Privacy &amp; Security ›
            Accessibility: switch the helper on there.
          </p>
          <GrantAccessibilityButton testId="computer-grant-accessibility" />
        </div>
      )}
      <Cell
        tone={heldNames.length ? 'error' : 'ok'}
        icon={heldNames.length ? ShieldAlert : ShieldCheck}
        title={heldNames.length ? `MuxCode holds ${heldNames.join(' and ')}` : 'MuxCode holds neither'}
        detail={heldNames.length
          ? 'Every command Claude runs would inherit it. Turn MuxCode off in System Settings › Privacy & Security; only the helper needs it.'
          : 'So no command Claude runs inherits them'}
        testId="computer-status-holds"
        className="border-t border-border-soft"
      />
      <Cell
        tone={fuses === 'closed' ? 'ok' : fuses === 'open' ? 'warn' : 'neutral'}
        icon={fuses === 'closed' ? ShieldCheck : fuses === 'open' ? ShieldAlert : undefined}
        title={fuses === 'closed' ? 'Electron fuses closed' : fuses === 'open' ? 'Electron fuses open' : 'Electron fuses'}
        detail={(
          <>
            {fuses === 'closed' ? 'Another program can’t start MuxCode as Node or open its debugger to pose as it.'
              : fuses === 'open' ? 'MuxCode’s fuses are open: another program could pose as MuxCode. A packaged build closes them.'
              : 'MuxCode couldn’t read them from its own app.'}
            {refusals > 0 && <span className="mt-1 block text-warning-text" data-testid="computer-peer-refusals">The helper turned away {plural(refusals, 'connection')} from something other than MuxCode.</span>}
          </>
        )}
        testId="computer-status-fuses"
        className="col-span-2 border-t border-l border-border-soft"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- where it lives

/** What the install state means, in the owner's words (main's own sentence wins when it has one: `helper.error`). */
const INSTALL_TEXT: Readonly<Record<HelperInstallState, string>> = {
  current: 'Installed. An app of its own, outside MuxCode, so macOS names it — not MuxCode — in its permission prompts.',
  stale: 'An older version. MuxCode replaces it the next time it starts the helper; the permission you gave it stays.',
  missing: 'Not installed. Setup installs it here.',
  foreign: 'Something that isn’t MuxCode’s helper is here. MuxCode won’t replace, open or remove it: check where it came from, and move it to the Trash yourself.',
  blocked: 'MuxCode can’t use this: it or ~/Applications is a symbolic link, other users can change ~/Applications or it is on another disk, or this build can’t check signatures.',
};

function HelperLocation({ state }: { state: ComputerState }) {
  const removing = useComputerStore((s) => !!s.busy.remove);
  const [confirming, setConfirming] = useState(false);
  const [removed, setRemoved] = useState(false);
  const location = state.helper.location;
  if (!location) return null;
  // `install` is present exactly when MuxCode installed the helper (release, or the test helper with a payload); without it the helper
  // runs in place (the dev build) and there is nothing to remove.
  const install = state.helper.install;
  const dev = !install && state.helper.build === 'dev';
  const removable = install === 'current' || install === 'stale';
  const sentence = (install === 'foreign' || install === 'blocked') && state.helper.phase === 'error' && state.helper.error
    ? state.helper.error
    : dev ? 'The dev helper runs where `npm run helper:dev` built it: its own permissions, separate from the release helper.'
    : install ? INSTALL_TEXT[install] : 'An app of its own, outside MuxCode.';
  const remove = async () => {
    const ok = await useComputerStore.getState().removeHelper();
    setConfirming(false);
    if (ok) setRemoved(true);
  };
  return (
    <div className="px-4 py-3.5" data-testid="computer-helper-location" data-install={install ?? ''}>
      <div className="flex flex-wrap items-start gap-3">
        <FolderOpen size={16} aria-hidden className={cn('mt-px shrink-0', install === 'foreign' || install === 'blocked' ? 'text-error' : 'text-text-3')} />
        <div className="min-w-[240px] flex-1">
          <div className="text-[12.5px] font-semibold text-text">Where the helper lives</div>
          <code className="selectable mt-0.5 block font-mono text-[11.5px] break-all text-text-2" data-testid="computer-helper-path">{location}</code>
          <p className={cn('mt-1 text-[11px] leading-[1.45]', install === 'foreign' || install === 'blocked' ? 'text-error-text' : 'text-text-3')}>{sentence}</p>
        </div>
        {removable && (
          <Button size="sm" variant="danger" onClick={() => setConfirming(true)} data-testid="computer-remove-helper">Remove the helper…</Button>
        )}
      </div>
      {removed && install !== 'current' && install !== 'stale' && (
        <p role="status" className="mt-2.5 rounded-[9px] border border-border bg-inset px-3 py-2 text-[11.5px] leading-normal text-text-2" data-testid="computer-helper-removed">
          The helper is in the Trash, and MuxCode asked macOS to forget the permissions it had. If System Settings still lists it under
          Privacy &amp; Security › Screen &amp; System Audio Recording, Accessibility or Input Monitoring: select{' '}
          <b className="font-semibold text-text">MuxCode Computer Helper</b>, then click −.
        </p>
      )}
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Remove MuxCode Computer Helper?"
        description="Computer control stays off until you set it up again."
        showTitle
        width={480}
        placement="center"
        actions={(
          <>
            <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button variant="danger" loading={removing} onClick={() => void remove()} data-testid="computer-remove-helper-confirm">Remove the helper</Button>
          </>
        )}
      >
        <ul className="flex list-disc flex-col gap-1.5 px-6 pt-1 pb-2 pl-10 text-[12.5px] leading-normal text-text-2">
          <li>Stops any session using your Mac.</li>
          <li>Quits the helper and moves <code className="font-mono text-[11.5px] text-text">{location}</code> to the Trash.</li>
          <li>Clears the permissions you gave it — Screen Recording, and Accessibility or Input Monitoring if you gave them. The helper’s only; MuxCode’s own are never touched.</li>
          <li>Turns computer control off. Setup installs the helper again.</li>
        </ul>
      </Dialog>
    </div>
  );
}

function StopNote({ state }: { state: ComputerState }) {
  return (
    <p className="px-4 py-3 text-[11.5px] leading-relaxed text-text-3" data-testid="computer-stop-note">
      Stop Claude any time with the Stop button in the corner of your screen, the ✱ Claude item in the menu bar, or the session’s chip.{' '}
      {state.accessibility === 'granted'
        ? 'Pressing Esc twice anywhere stops it too; a single Esc still reaches your app.'
        : 'Pressing Esc twice to stop needs Accessibility, which the helper doesn’t have yet.'}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------------------------- app by app

interface AppRow { app: AppRef; policy: ComputerApp['policy']; rule?: ComputerRule }

function AppsTable({ rules, apps, onRule, onAdd }: {
  rules?: ComputerRule[]; apps?: ComputerApp[]; onRule(app: AppRef, choice: RuleChoice): Promise<void>; onAdd(): void;
}) {
  const [adding, setAdding] = useState(false);
  const rows = useMemo<AppRow[] | undefined>(() => {
    if (!rules || !apps) return undefined;
    const policyOf = (a: AppRef) => apps.find((x) => x.app.bundleId === a.bundleId && x.app.teamId === a.teamId)?.policy ?? {};
    const out: AppRow[] = rules.filter((r) => r.mode === 'allow').map((r) => ({ app: r.app, policy: policyOf(r.app), rule: r }));
    // The kinds of app a card treats differently, as information rows: a browser, a terminal or IDE, Finder, a finance app.
    for (const a of apps) {
      if (a.policy.never || (!a.policy.ceiling && !a.policy.warning)) continue;
      if (out.some((r) => r.app.bundleId === a.app.bundleId) || rules.some((r) => r.app.bundleId === a.app.bundleId)) continue;
      out.push({ app: a.app, policy: a.policy, rule: a.rule });
    }
    return out;
  }, [rules, apps]);

  return (
    <section className="mt-2 flex flex-col gap-2" aria-labelledby="computer-apps-heading">
      <SectionLabel as="h3" id="computer-apps-heading" className="px-0.5" action={<span className="text-[11.5px] font-normal tracking-normal text-text-3 normal-case">An app not listed asks each session</span>}>
        App by app
      </SectionLabel>
      <div className="overflow-hidden rounded-[11px] border border-border bg-surface">
        <table className="w-full border-collapse" data-testid="computer-apps-table">
          <thead>
            <tr className="border-b border-border-soft">
              <Th className="pl-4 text-left">App</Th>
              <Th className="w-[64px]">See</Th>
              <Th className="w-[64px]">Click</Th>
              <Th className="w-[88px]">Type &amp; keys</Th>
              <Th className="w-[230px] pr-4 text-right">Rule</Th>
            </tr>
          </thead>
          <tbody>
            {!rows ? (
              <tr><td colSpan={5} className="px-4 py-3 text-[12px] text-text-3"><Spinner size={12} className="mr-2 inline" />Reading rules…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-3 text-[12px] text-text-3">No rules yet: Claude asks each session for every app.</td></tr>
            ) : rows.map((r) => <AppTableRow key={`${r.app.bundleId}|${r.app.teamId}`} row={r} onRule={onRule} />)}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-2 border-t border-border-soft px-4 py-3">
          <Button size="sm" variant="secondary" icon={Plus} data-testid="computer-add-app" onClick={() => setAdding(true)} disabled={!apps}>Add an app…</Button>
          <span className="flex-1" />
          <span className="text-[11.5px] text-text-3">“Without asking” still shows the border and the Stop button while Claude acts.</span>
        </div>
      </div>
      {apps && (
        <AddAppDialog
          open={adding}
          onOpenChange={setAdding}
          apps={apps}
          onAdd={async (app, choice) => {
            await onRule(app, choice);
            setAdding(false);
            onAdd();
          }}
        />
      )}
    </section>
  );
}

function Th({ children, className }: { children: ReactNode; className?: string }) {
  return <th className={cn('px-2 pt-2.5 pb-2 text-center text-[10px] font-bold tracking-[0.07em] text-text-3 uppercase', className)}>{children}</th>;
}

const RULE_CHOICES: RuleChoice[] = ['ask', 'see', 'click', 'type', 'never'];

export function ruleOptions(app: AppRef, policy: ComputerApp['policy']): SelectOption[] {
  return RULE_CHOICES.map((c) => ({
    value: c,
    label: RULE_LABEL[c],
    textValue: RULE_LABEL[c],
    // An allow rule for an unsigned app is refused (plan §5.5): it can't be told from an impostor.
    disabled: c !== 'ask' && c !== 'never' && app.signed === false,
    // Click takes effect now (Phase C); Full acts as Click until this version can type.
    description: c === 'click' || c === 'type'
      ? (AVAILABLE_LEVELS.includes(c) ? undefined : 'Clicks only, until this version can type')
      : c === 'see' && policy.warning === 'finance' ? 'A finance app: Claude could see your money' : undefined,
  }));
}

function AppTableRow({ row, onRule }: { row: AppRow; onRule(app: AppRef, choice: RuleChoice): Promise<void> }) {
  const { app, policy, rule } = row;
  const choice = ruleChoice(rule);
  const allowed = rule?.mode === 'allow' ? rule.level : undefined;
  const ceiling = policy.ceiling;
  const note = policy.warning === 'finance' ? WARNING_TEXT.finance
    : ceiling ? ceilingRowNote(ceiling)
    : policy.warning ? WARNING_TEXT[policy.warning]
    : undefined;
  const cell = (level: ComputerLevel, i: number) => {
    if (allowed && levelAtLeast(allowed, level)) {
      return <Yes warn={level === 'type' || policy.warning === 'finance'} label={`${level}: without asking`} />;
    }
    if (ceiling && !levelAtLeast(ceiling.level, level)) {
      return <span className="inline-flex justify-center text-text-4" title="Only with a rule or bypass mode"><Lock size={12} aria-label="Only with a rule or bypass mode" /></span>;
    }
    return <span className="text-[11px] text-text-4" aria-label={`${COMPUTER_LEVELS[i]}: asks`}>asks</span>;
  };
  return (
    <tr className="border-t border-border-soft first:border-t-0" data-testid={`computer-app-${app.bundleId}`}>
      <td className="h-[46px] py-1.5 pl-4 text-left">
        <span className="flex min-w-0 items-center gap-2.5">
          <AppIcon app={app} size={22} />
          <span className="min-w-0">
            <span className="block truncate text-[12.5px] font-medium text-text">{app.name}</span>
            {note && (
              <span className={cn('block text-[11px] leading-snug', policy.warning === 'finance' ? 'text-warning-text' : 'text-text-3')} data-testid="computer-app-note">
                {policy.warning === 'finance' && <TriangleAlert size={11} aria-hidden className="mr-1 inline align-[-1px]" />}
                {note}
              </span>
            )}
          </span>
        </span>
      </td>
      {COMPUTER_LEVELS.map((l, i) => <td key={l} className="px-2 text-center">{cell(l, i)}</td>)}
      <td className="pr-4 text-right">
        <Select
          size="pill"
          className="ml-auto"
          aria-label={`Rule for ${app.name}`}
          value={choice}
          options={ruleOptions(app, policy)}
          onValueChange={(v) => void onRule(app, v as RuleChoice)}
        />
      </td>
    </tr>
  );
}

function Yes({ warn, label }: { warn?: boolean; label: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      className={cn(
        'inline-flex size-5 items-center justify-center rounded-full',
        warn ? 'bg-warning-soft text-warning-text shadow-[inset_0_0_0_1px_var(--mux-warning-border)]' : 'bg-success-soft text-success-text shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--mux-success)_30%,transparent)]',
      )}
    >
      <Check size={12} strokeWidth={2.8} aria-hidden />
    </span>
  );
}

function AddAppDialog({ open, onOpenChange, apps, onAdd }: {
  open: boolean; onOpenChange(open: boolean): void; apps: ComputerApp[]; onAdd(app: AppRef, choice: RuleChoice): Promise<void>;
}) {
  const candidates = useMemo(() => [...apps].sort((a, b) => Number(!!a.policy.never) - Number(!!b.policy.never) || a.app.name.localeCompare(b.app.name)), [apps]);
  const [picked, setPicked] = useState<string>();
  const [choice, setChoice] = useState<RuleChoice>('see');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setPicked(undefined);
      setChoice('see');
    }
  }, [open]);
  const app = candidates.find((a) => a.app.bundleId === picked);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add an app"
      description="Choose an app, then what Claude may do in it without asking."
      showTitle
      width={480}
      placement="center"
      actions={(
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!app || busy}
            loading={busy}
            data-testid="computer-add-app-confirm"
            onClick={async () => {
              if (!app) return;
              setBusy(true);
              try {
                await onAdd(app.app, choice);
              } finally {
                setBusy(false);
              }
            }}
          >
            Add rule
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 px-5 pb-4">
        <div role="radiogroup" aria-label="App" className="flex max-h-[260px] flex-col overflow-y-auto rounded-[9px] border border-border">
          {candidates.map((a) => {
            const never = a.policy.never;
            return (
              <label
                key={a.app.bundleId}
                className={cn(
                  'flex h-10 items-center gap-2.5 border-t border-border-soft px-3 text-[12.5px] first:border-t-0 has-[input:focus-visible]:bg-surface-2',
                  never ? 'text-text-3' : 'text-text hover:bg-surface-2',
                  picked === a.app.bundleId && 'bg-surface-3',
                )}
              >
                <input
                  type="radio"
                  name="computer-add-app"
                  className="sr-only"
                  disabled={!!never}
                  checked={picked === a.app.bundleId}
                  onChange={() => setPicked(a.app.bundleId)}
                  aria-label={never ? `${a.app.name}: never available (${NEVER_LABEL[never]})` : a.app.name}
                />
                <AppIcon app={a.app} size={20} className={never ? 'opacity-60' : undefined} />
                <span className="min-w-0 flex-1 truncate">{a.app.name}</span>
                {never ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-error-text"><Ban size={11} aria-hidden />Never: {NEVER_LABEL[never]}</span>
                ) : a.policy.warning === 'finance' ? (
                  <span className="inline-flex items-center gap-1 text-[11px] text-warning-text"><TriangleAlert size={11} aria-hidden />Finance app</span>
                ) : a.running ? <span className="text-[11px] text-text-4">running</span> : null}
                {picked === a.app.bundleId && <Check size={14} aria-hidden className="text-primary" />}
              </label>
            );
          })}
        </div>
        <Select
          label="Rule"
          value={choice}
          onValueChange={(v) => setChoice(v as RuleChoice)}
          options={app ? ruleOptions(app.app, app.policy) : ruleOptions({ bundleId: '', teamId: null, name: '' }, {})}
        />
        {app?.policy.warning === 'finance' && choice !== 'ask' && choice !== 'never' && (
          <p className="flex items-start gap-2 rounded-[8px] border border-warning-border bg-warning-soft px-2.5 py-2 text-[12px] text-text" data-testid="computer-add-app-warning">
            <TriangleAlert size={14} aria-hidden className="mt-px shrink-0 text-warning" />
            {WARNING_TEXT.finance}
          </p>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------- never

const NEVER_ICONS: Readonly<Record<Exclude<NeverReason, 'owner'>, LucideIcon>> = {
  muxcode: Monitor, anthropic: Monitor, passwords: KeyRound, security: ShieldAlert, systemSettings: SettingsIcon,
  systemUi: Command, installer: Package, scripting: ScrollText,
};

function NeverCard({ rules, onRemove }: { rules?: ComputerRule[]; onRemove(app: AppRef): void }) {
  const owner = (rules ?? []).filter((r) => r.mode === 'never');
  return (
    <section className="mt-2 flex flex-col gap-2" aria-labelledby="computer-never-heading">
      <SectionLabel as="h3" id="computer-never-heading" className="px-0.5 text-error-text">Claude can never touch these</SectionLabel>
      <div className="overflow-hidden rounded-[11px] border border-[color-mix(in_srgb,var(--mux-error)_30%,transparent)] bg-[color-mix(in_srgb,var(--mux-error)_5%,var(--mux-surface))]" data-testid="computer-never-list">
        <p className="px-4 py-3 text-[12px] text-text-2">
          Refused at every setting, by rules and bypass mode too, and nothing is asked. <Lock size={11} aria-hidden className="inline align-[-1px]" /> Built in: these can’t be removed.
        </p>
        <ul className="grid grid-cols-2">
          {(Object.keys(NEVER_ROWS) as Exclude<NeverReason, 'owner'>[]).map((r) => (
            <NeverRow key={r} icon={NEVER_ICONS[r]} label={NEVER_ROWS[r]} />
          ))}
          <NeverRow icon={PanelTop} label="Menu bar and background apps (no Dock icon)" />
          <NeverRow icon={TextCursorInput} label="Password fields, in any app" />
          <NeverRow icon={Command} label="System shortcuts: ⌘Q ⌘Tab ⌘Space ⌥⌘Esc" />
          {owner.map((r) => (
            <li key={r.app.bundleId} className="flex min-h-10 items-center gap-2.5 border-t border-border-soft px-4 py-1.5 text-[12.5px] odd:border-r" data-testid={`computer-never-${r.app.bundleId}`}>
              <AppIcon app={r.app} size={20} />
              <span className="min-w-0 flex-1 truncate text-text">{r.app.name} <span className="text-text-3">· added by you</span></span>
              <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => onRemove(r.app)} aria-label={`Remove ${r.app.name} from the never list`}>Remove</Button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function NeverRow({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <li className="flex min-h-10 items-center gap-2.5 border-t border-border-soft px-4 py-1.5 text-[12.5px] odd:border-r">
      <span aria-hidden className="inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-surface-3 text-text-2"><Icon size={12} /></span>
      <span className="min-w-0 flex-1 text-text">{label}</span>
      <Lock size={12} aria-label="Built in" className="shrink-0 text-text-4" />
    </li>
  );
}

// ---------------------------------------------------------------------------------------------------------------- the log

function ActivityLog({ log }: { log?: ComputerAuditEntry[] }) {
  const accounts = useAccountsStore((s) => s.accounts);
  return (
    <section className="mt-2 flex flex-col gap-2" aria-labelledby="computer-log-heading">
      <SectionLabel as="h3" id="computer-log-heading" className="px-0.5" action={<span className="text-[11.5px] font-normal tracking-normal text-text-3 normal-case">On this Mac only · the file is readable by you only</span>}>
        Activity log
      </SectionLabel>
      <div className="overflow-hidden rounded-[11px] border border-border bg-surface">
        <table className="w-full border-collapse text-left" data-testid="computer-audit-log">
          <thead>
            <tr className="border-b border-border-soft">
              <Th className="w-[84px] pl-4 text-left">Time</Th>
              <Th className="w-[36px] text-left"><span className="sr-only">Account</span></Th>
              <Th className="w-[130px] text-left">App</Th>
              <Th className="w-[96px] text-left">Action</Th>
              <Th className="pr-4 text-left">Detail</Th>
            </tr>
          </thead>
          <tbody>
            {!log ? (
              <tr><td colSpan={5} className="px-4 py-3 text-[12px] text-text-3"><Spinner size={12} className="mr-2 inline" />Reading the log…</td></tr>
            ) : log.length === 0 ? (
              <tr><td colSpan={5} className="px-4 py-3 text-[12px] text-text-3">Nothing yet. Every screenshot, answer and refusal is listed here.</td></tr>
            ) : log.map((e, i) => {
              const account = accounts.find((a) => a.id === e.accountId);
              const outcome = OUTCOME_WORD[e.outcome];
              return (
                <tr key={`${e.ts}-${i}`} className="border-t border-border-soft first:border-t-0" data-testid="computer-audit-row">
                  <td className="h-9 pl-4 font-mono text-[11px] text-text-3 tabular">{clockTime(e.ts)}</td>
                  <td>{account && <AccountMonogram account={account} size={17} variant="outline" />}</td>
                  <td className="text-[11.5px]">
                    {e.app ? <span className="flex min-w-0 items-center gap-1.5"><AppIcon app={e.app} size={16} /><span className="truncate">{e.app.name}</span></span> : <span className="text-text-4">—</span>}
                  </td>
                  <td className={cn('text-[11.5px] font-semibold', outcome.tone === 'success' ? 'text-success-text' : outcome.tone === 'error' ? 'text-error-text' : outcome.tone === 'warning' ? 'text-warning-text' : 'text-text-2')}>
                    {e.outcome === 'done' && e.tool ? e.tool.replace(/_/g, ' ') : outcome.word}
                  </td>
                  <td className="py-1.5 pr-4 text-[11.5px] text-text-2">
                    <span className="flex flex-wrap items-center gap-1.5">
                      {e.textHmac ? <span>{plural(e.length ?? 0, 'character')}</span> : <span className="selectable">{e.detail}</span>}
                      {e.textHmac && <HashChip hex={e.textHmac} />}
                      {e.sha256 && <HashChip hex={e.sha256} />}
                      {e.warning === 'finance' && (
                        <span className="inline-flex items-center gap-1 rounded-chip border border-warning-border bg-warning-soft px-1.5 text-[10.5px] font-semibold text-warning-text" title={WARNING_TEXT.finance}>
                          <TriangleAlert size={10} aria-hidden />Finance app
                        </span>
                      )}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex items-center gap-2 border-t border-border-soft px-4 py-2.5">
          <Hash size={14} aria-hidden className="shrink-0 text-text-3" />
          <p className="flex-1 text-[11.5px] text-text-3">Typed text and screenshots are logged as a hash, never as the text or the picture.</p>
          <Button size="sm" variant="secondary" icon={FolderOpen} data-testid="computer-reveal-log" onClick={() => void api.computer.revealAuditLog().catch((err) => fail("Couldn't show the log", err))}>
            Reveal log
          </Button>
        </div>
      </div>
    </section>
  );
}

function HashChip({ hex }: { hex: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-[5px] border border-border-soft bg-surface-2 px-1.5 font-mono text-[11px] text-text-2" title={`SHA-256 ${hex}`}>
      <Hash size={10} aria-hidden />{shortHash(hex)}
    </span>
  );
}
