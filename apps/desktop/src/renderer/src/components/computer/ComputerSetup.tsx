// Computer control's first-run setup (plan §6.4, Direction B samples b-setup-1..3): a rail of three steps and one step at a time.
//
//   1. Install the helper — why MuxCode holds no screen permissions and a separate signed helper does, and where it goes: an app of its
//      own in ~/Applications (macOS names an app nested inside another app after the outer one, TF 5.17), then
//      `computer.installHelper()` (main extracts it from its payload, verifies its signature, moves it into place, launches it through
//      LaunchServices, and runs the mutual signature and responsibility checks). Errors are shown as the sentences main sends.
//   2. Allow it in System Settings — Screen Recording for the HELPER ("MuxCode Computer Helper"), never MuxCode; the card shows the exact
//      row to switch on. Accessibility (clicking, Phase C) is optional: its card offers "Grant Accessibility to the helper", and setup is
//      done without it — Settings and a card offer the same button later.
//   3. Test a screenshot (optional) — exactly what Claude would see of one app, kept in this page's memory only and dropped when it
//      closes.
//
// Setup is done once the helper holds Screen Recording (the owner, 2026-09-27): main records `computerSetupDone` the moment it reads the
// grant, so step 2 can already finish and the test screenshot is offered, not required. Finish (step 2's or step 3's) stores
// computerSetupDone, turns the master switch on and opens Settings.

import {
  ArrowLeft, ArrowRight, Check, CircleCheck, Download, ExternalLink, Eye, FolderOpen, Info, MousePointerClick, RotateCw, ScanEye, TriangleAlert, X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ComputerApp, ComputerState, ComputerTestCapture } from '@shared/computer';
import { api, errorMessage } from '../../lib/api';
import { CLICK_BLOCKER_TEXT, clickBlocker, formatMegabytes } from '../../lib/computer';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../state/appStore';
import { useComputerState, useComputerStore } from '../../state/computerStore';
import { useUiStore } from '../../state/uiStore';
import { BackButton } from '../layout/BackButton';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { Spinner } from '../ui/Spinner';
import { ClaudeMark } from '../ui/Surfaces';
import { GrantAccessibilityButton } from './AccessibilityAction';
import { AppIcon } from './AppIcon';
import { HelperTile } from './AppTile';

type Step = 1 | 2 | 3;

const STEPS: { title: string; detail: string }[] = [
  { title: 'Install the helper', detail: 'A small signed app of its own' },
  { title: 'Allow it in System Settings', detail: 'Screen Recording for the helper' },
  { title: 'Test a screenshot', detail: 'Optional: see exactly what Claude would see' },
];

const HELPER_NAME = 'MuxCode Computer Helper';

export function ComputerSetup() {
  const state = useComputerState();
  const [step, setStep] = useState<Step>();
  // The first state decides where the page opens: a running helper skips its install step.
  useEffect(() => {
    if (step === undefined && state) setStep(state.helper.phase === 'ready' ? 2 : 1);
  }, [state, step]);

  const shown = step ?? 1;
  const reachable = (s: Step) => s === 1 || (s === 2 && state?.helper.phase === 'ready') || (s === 3 && state?.helper.phase === 'ready' && state.screenRecording === 'granted');

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[300px_minmax(0,1fr)]" data-testid="computer-setup" data-step={shown}>
      <nav aria-label="Set up computer control" className="flex min-h-0 flex-col gap-1.5 border-r border-border bg-chrome px-6 pt-7 pb-6">
        <BackButton className="mb-3 -ml-2 self-start" />
        <div className="type-section px-2.5 pb-2.5">Set up computer control</div>
        <ol className="flex flex-col gap-1.5">
          {STEPS.map((s, i) => {
            const n = (i + 1) as Step;
            const done = n < shown;
            const on = n === shown;
            return (
              <li key={s.title}>
                <button
                  type="button"
                  aria-current={on ? 'step' : undefined}
                  disabled={!reachable(n) || on}
                  onClick={() => setStep(n)}
                  className={cn('flex w-full items-start gap-3 rounded-[10px] px-2.5 py-2.5 text-left transition-colors duration-150 disabled:cursor-default', on ? 'bg-chrome-selected' : 'enabled:hover:bg-chrome-hover')}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'inline-flex size-6 shrink-0 items-center justify-center rounded-full border-[1.5px] text-[12px] font-bold',
                      done ? 'border-success bg-success text-white' : on ? 'border-primary text-primary-text' : 'border-border-strong text-text-3',
                    )}
                  >
                    {done ? <Check size={13} strokeWidth={3} /> : n}
                  </span>
                  <span>
                    <span className={cn('block text-[13px] font-semibold', done || on ? 'text-text' : 'text-text-2')}>
                      {s.title}
                      {done && <span className="sr-only"> (done)</span>}
                    </span>
                    <span className="mt-0.5 block text-[11.5px] text-text-3">{s.detail}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
        <div className="flex-1" />
        <p className="px-2.5 text-[11.5px] leading-normal text-text-3">
          Turn it off any time in Settings › Computer control. Nothing is granted to MuxCode itself.
        </p>
      </nav>
      <div className="flex min-h-0 flex-col overflow-y-auto">
        <div className="m-auto w-full max-w-[860px] px-14 py-10">
          {!state ? (
            <div className="flex items-center gap-2 text-[13px] text-text-3"><Spinner size={14} />Checking computer control…</div>
          ) : shown === 1 ? (
            <InstallStep state={state} onNext={() => setStep(2)} />
          ) : shown === 2 ? (
            <PermissionsStep state={state} onBack={() => setStep(1)} onNext={() => setStep(3)} />
          ) : (
            <TestStep state={state} onBack={() => setStep(2)} />
          )}
        </div>
      </div>
    </div>
  );
}

function Heading({ step, title, optional, children }: { step: Step; title: string; optional?: boolean; children: ReactNode }) {
  return (
    <>
      <div className="type-section">Step {step} of 3{optional ? ' · optional' : ''}</div>
      <h1 className="mt-1.5 text-[26px] leading-tight font-semibold tracking-[-0.01em] text-text">{title}</h1>
      <p className="mt-2 max-w-[720px] text-[14px] leading-[1.6] text-text-2">{children}</p>
    </>
  );
}

/** Finish: setup is done, computer control on, and Settings opens. The same from step 2 (the test is optional) and from step 3. */
function useFinish(): { finishing: boolean; finish(): Promise<void> } {
  const updateSettings = useAppStore((s) => s.updateSettings);
  const navigate = useUiStore((s) => s.navigate);
  const [finishing, setFinishing] = useState(false);
  const finish = async () => {
    setFinishing(true);
    const saved = await updateSettings({ computerSetupDone: true, computerControl: true });
    setFinishing(false);
    if (saved) navigate({ name: 'settings', section: 'computer-control' });
  };
  return { finishing, finish };
}

// ---------------------------------------------------------------------------------------------------------------- step 1

function InstallStep({ state, onNext }: { state: ComputerState; onNext(): void }) {
  const starting = useComputerStore((s) => !!s.busy.install || !!s.busy.start) || state.helper.phase === 'starting';
  const ready = state.helper.phase === 'ready';
  const back = useUiStore((s) => s.back);
  const install = async () => {
    const ok = await useComputerStore.getState().installHelper();
    if (ok && useComputerStore.getState().state?.helper.phase === 'ready') onNext();
  };
  // The size is read by main (`helper.bytes`: the payload's manifest, or the dev bundle), never written here; absent for the test helper.
  const size = state.helper.bytes ? `${formatMegabytes(state.helper.bytes)} · ` : '';
  // Installed by MuxCode (`install` present: release, or the test helper with a payload) or run in place (the dev build).
  const dev = !state.helper.install && state.helper.build === 'dev';
  const footnote = state.helper.fake ? 'Test helper'
    : dev ? `${size}Dev build · its own permissions, separate from the release helper`
    : `${size}Developer ID signed · hardened runtime · an app of its own`;
  const installed = state.helper.install === 'current';
  return (
    <div>
      <Heading step={1} title="MuxCode holds no screen permissions. A helper does.">
        To see and use apps, macOS needs Screen Recording and, for clicking and typing, Accessibility. MuxCode asks you to give them to a
        separate, small app — <b className="font-semibold text-text">{HELPER_NAME}</b> — and never to MuxCode.
      </Heading>
      <div className="mt-6 grid grid-cols-[1fr_40px_1fr_40px_1fr] items-stretch" aria-label="How it fits together">
        <Node title="MuxCode" icon={<ClaudeMark size={20} />}>
          Runs your sessions. Asks you before each app. Holds <b className="font-semibold text-text">no</b> screen permissions.
        </Node>
        <Arrow />
        <Node title="Computer Helper" icon={<HelperTile size={22} />} highlight>
          Holds the permissions. Only obeys requests signed by MuxCode.
        </Node>
        <Arrow />
        <Node
          title="Apps you allow"
          icon={(
            <span className="flex gap-1">
              <AppIcon app={{ bundleId: 'com.apple.Preview', name: 'Preview' }} size={20} />
              <AppIcon app={{ bundleId: 'com.apple.Notes', name: 'Notes' }} size={20} />
            </span>
          )}
        >
          Nothing else is captured or touched. Your screen shows a border while Claude looks or acts.
        </Node>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-[11px] border border-[color-mix(in_srgb,var(--mux-error)_30%,transparent)] bg-error-soft px-4 py-3.5 text-[12.5px] leading-[1.55]">
          <div className="flex items-center gap-2 font-semibold text-error-text"><X size={15} strokeWidth={2.4} aria-hidden />If MuxCode held them</div>
          <p className="mt-1.5 text-text-2">
            Every command Claude runs starts from MuxCode, and macOS passes MuxCode’s permissions down to it. Any command in any session could
            take screenshots silently, skipping your approval.
          </p>
        </div>
        <div className="rounded-[11px] border border-[color-mix(in_srgb,var(--mux-success)_30%,transparent)] bg-success-soft px-4 py-3.5 text-[12.5px] leading-[1.55]">
          <div className="flex items-center gap-2 font-semibold text-success-text"><Check size={15} strokeWidth={2.4} aria-hidden />With the helper</div>
          <p className="mt-1.5 text-text-2">
            Commands Claude runs get nothing. The helper checks MuxCode’s signature on every connection and captures only the apps you’ve allowed.
          </p>
        </div>
      </div>
      {state.helper.location && (
        <p className="mt-4 flex items-start gap-2.5 rounded-[10px] border border-border bg-surface px-3.5 py-2.5 text-[12.5px] leading-normal text-text-2" data-testid="computer-setup-location">
          <FolderOpen size={15} aria-hidden className="mt-px shrink-0 text-text-3" />
          <span>
            {dev ? 'Runs from ' : installed ? 'Installed at ' : 'Installs to '}
            <code className="selectable font-mono text-[12px] break-all text-text">{state.helper.location}</code>
            {dev
              ? '. The dev helper runs where it was built.'
              : '. An app of its own, never inside MuxCode: macOS names an app inside another app after that app, and these permissions must name the helper. MuxCode checks the helper’s signature before every launch.'}
          </span>
        </p>
      )}
      {state.helper.phase === 'error' && state.helper.error && (
        <p role="alert" className="mt-4 flex items-start gap-2 rounded-[10px] border border-[color-mix(in_srgb,var(--mux-error)_30%,transparent)] bg-error-soft px-3.5 py-2.5 text-[12.5px] text-text" data-testid="computer-setup-error">
          <TriangleAlert size={15} aria-hidden className="mt-px shrink-0 text-error" />
          <span className="selectable">{state.helper.error}</span>
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-2.5">
        {ready ? (
          <Button size="lg" variant="primary" icon={ArrowRight} onClick={onNext} data-testid="computer-setup-install">Helper running · Continue</Button>
        ) : (
          <Button size="lg" variant="primary" icon={Download} loading={starting} onClick={() => void install()} data-testid="computer-setup-install">
            {state.helper.phase === 'error' ? 'Try again' : installed ? 'Start the helper' : 'Install the helper'}
          </Button>
        )}
        <Button size="lg" variant="ghost" onClick={() => back()}>Not now</Button>
        <span className="flex-1" />
        <span className="text-[12px] text-text-3" data-testid="computer-setup-footnote">{footnote}</span>
      </div>
    </div>
  );
}

function Node({ title, icon, highlight, children }: { title: string; icon: ReactNode; highlight?: boolean; children: ReactNode }) {
  return (
    <div className={cn('rounded-[12px] border bg-surface p-3.5', highlight ? 'border-[color-mix(in_srgb,var(--mux-primary)_45%,transparent)]' : 'border-border')}>
      <div className="flex items-center gap-2">
        {icon}
        <b className="text-[13px] font-semibold text-text">{title}</b>
      </div>
      <p className="mt-2 text-[12px] leading-normal text-text-2">{children}</p>
    </div>
  );
}

const Arrow = () => (
  <div aria-hidden className="flex items-center justify-center text-text-4"><ArrowRight size={20} /></div>
);

// ---------------------------------------------------------------------------------------------------------------- step 2

function PermissionsStep({ state, onBack, onNext }: { state: ComputerState; onBack(): void; onNext(): void }) {
  const busy = useComputerStore((s) => s.busy);
  const { finishing, finish } = useFinish();
  const [asked, setAsked] = useState(false);
  const [askedAccess, setAskedAccess] = useState(false);
  const screen = state.screenRecording === 'granted';
  const blocker = clickBlocker(state);
  // Granted and usable; macOS can lag a moment on letting the helper post events (main's `click` says so).
  const access = state.accessibility === 'granted' && blocker !== 'accessibility';
  const ask = async () => {
    setAsked(true);
    await useComputerStore.getState().requestPermission('screenRecording');
  };
  return (
    <div>
      <Heading step={2} title="Switch on the helper in System Settings">
        Each button opens the right page of System Settings. Switch on <b className="font-semibold text-text">{HELPER_NAME}</b> there — not
        MuxCode. This page notices when you’re done.
      </Heading>
      <div className="mt-5 grid grid-cols-2 gap-3.5">
        <PermCard
          testId="computer-perm-screen"
          icon={ScanEye}
          title="Screen Recording"
          state={screen ? 'granted' : asked ? 'waiting' : 'off'}
          pane="Screen & System Audio Recording"
          on={screen}
          body={<>Lets Claude <b className="font-semibold text-text">see</b> the apps you allow. Enough for view only.</>}
        >
          {!screen && (
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" loading={busy.screenRecording} onClick={() => void ask()} data-testid="computer-open-screen-settings">
                Open Screen Recording settings
                <ExternalLink size={13} aria-hidden />
              </Button>
              {asked && (
                <Button variant="secondary" icon={RotateCw} loading={busy.restart} onClick={() => void useComputerStore.getState().restartHelper()} data-testid="computer-setup-reopen">
                  Reopen the helper
                </Button>
              )}
            </div>
          )}
          <p className="text-[11.5px] text-text-3">macOS may ask you to reopen the helper. MuxCode does that for you.</p>
        </PermCard>
        <PermCard
          testId="computer-perm-accessibility"
          icon={MousePointerClick}
          title="Accessibility"
          state={access ? 'granted' : askedAccess ? 'waiting' : 'optional'}
          pane="Accessibility"
          on={access}
          body={<>Lets Claude <b className="font-semibold text-text">click</b> in the apps you allow it to. Optional: setup is done without it, and Settings offers it later.</>}
        >
          {!access && (blocker === 'helper' || blocker === 'fuses') ? (
            <p className="text-[11.5px] text-warning-text" data-testid="computer-setup-click-blocked">{CLICK_BLOCKER_TEXT[blocker]}</p>
          ) : !access && (
            <GrantAccessibilityButton size="md" className="self-start" testId="computer-setup-accessibility" onAsked={() => setAskedAccess(true)} />
          )}
        </PermCard>
      </div>
      <div className="mt-4 flex items-start gap-3 rounded-[10px] border border-warning-border bg-warning-soft px-3.5 py-3" role="note">
        <TriangleAlert size={16} aria-hidden className="mt-px shrink-0 text-warning" />
        <p className="text-[12.5px] leading-normal text-text-2">
          <b className="font-semibold text-text">If a prompt names MuxCode, choose Don’t Allow.</b> These permissions belong to the helper only.
          MuxCode will never ask for them: a prompt that names MuxCode means something is wrong, and allowing it would pass the permission to
          every command Claude runs.
        </p>
      </div>
      {screen && (
        <p className="mt-4 flex items-start gap-2 text-[12.5px] leading-normal text-text-2" data-testid="computer-setup-done-note" role="status">
          <CircleCheck size={15} aria-hidden className="mt-px shrink-0 text-success" />
          <span>
            <b className="font-semibold text-text">Set up.</b> The helper holds Screen Recording, so computer control is ready. Finish turns it
            on; a test screenshot is optional.{!access && ' Clicking also needs Accessibility, whenever you like.'}
          </span>
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center gap-2.5">
        <Button size="lg" variant="secondary" icon={ArrowLeft} onClick={onBack}>Back</Button>
        <span className="flex-1" />
        <Button size="lg" variant="ghost" disabled={!screen} onClick={onNext} data-testid="computer-setup-test">Test a screenshot</Button>
        <Button size="lg" variant="primary" disabled={!screen} loading={finishing} onClick={() => void finish()} data-testid="computer-setup-finish">
          Finish set-up
        </Button>
      </div>
    </div>
  );
}

/** `optional`: Accessibility, which setup doesn't need (clicking does). */
type PermState = 'granted' | 'waiting' | 'off' | 'optional';

function PermCard({ testId, icon: Icon, title, state, pane, on, body, children }: {
  testId: string; icon: typeof ScanEye; title: string; state: PermState; pane: string; on: boolean; body: ReactNode; children?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      data-state={state}
      className={cn(
        'flex flex-col gap-2.5 rounded-[12px] border bg-surface p-4',
        state === 'granted' && 'border-[color-mix(in_srgb,var(--mux-success)_30%,transparent)]',
        state === 'waiting' && 'border-[color-mix(in_srgb,var(--mux-primary)_55%,transparent)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--mux-primary)_12%,transparent)]',
        (state === 'off' || state === 'optional') && 'border-border',
      )}
    >
      <div className="flex items-center gap-2.5">
        <Icon size={20} aria-hidden className="text-text-2" />
        <b className="flex-1 text-[14px] font-semibold text-text">{title}</b>
        <PermChip state={state} />
      </div>
      <p className="text-[12.5px] leading-[1.55] text-text-2">{body}</p>
      <SystemPane title={pane} on={on} />
      {children}
    </div>
  );
}

function PermChip({ state }: { state: PermState }) {
  const base = 'inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-chip border px-2 text-[11.5px] font-semibold';
  switch (state) {
    case 'granted':
      return <span className={cn(base, 'border-[color-mix(in_srgb,var(--mux-success)_35%,transparent)] bg-success-soft text-success-text')}><Check size={12} strokeWidth={2.6} aria-hidden />On</span>;
    case 'waiting':
      return <span className={cn(base, 'border-border bg-surface-2 text-text-2')}><Spinner size={11} />Waiting for you</span>;
    case 'optional':
      return <span className={cn(base, 'border-border bg-surface-2 text-text-3')}>Optional</span>;
    default:
      return <span className={cn(base, 'border-border bg-surface-2 text-text-3')}>Off</span>;
  }
}

/**
 * The row the owner is looking for in System Settings, drawn the way macOS draws it (its own neutral palette, not MuxCode's tokens, so it
 * reads as "that window over there"): the pane's path, then MuxCode Computer Helper with its switch.
 */
function SystemPane({ title, on }: { title: string; on: boolean }) {
  return (
    <div
      aria-hidden
      className={cn(
        'overflow-hidden rounded-[10px] border border-[#3b3b3e] font-[-apple-system,system-ui,sans-serif] light:border-[#d9d9dc]',
      )}
    >
      <div className="bg-[#2b2b2d] px-2.5 py-[7px] text-[10.5px] font-semibold text-[#a0a0a6] light:bg-[#f1f1f3] light:text-[#6e6e73]">
        System Settings › Privacy &amp; Security › {title}
      </div>
      <div className="flex items-center gap-2.5 bg-[#232325] px-2.5 py-[9px] text-[12.5px] text-[#e5e5e7] light:bg-white light:text-[#1d1d1f]">
        <HelperTile size={20} className="bg-[#3a3a3d] text-[#e5e5e7] shadow-none light:bg-[#e8e8ea] light:text-[#1d1d1f]" />
        {HELPER_NAME}
        <span className="flex-1" />
        <span className={cn('relative h-5 w-[34px] rounded-full', on ? 'bg-[#2f7cf6]' : 'bg-[#48484c] light:bg-[#e3e3e6]')}>
          <span className={cn('absolute top-0.5 size-4 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.3)]', on ? 'right-0.5' : 'left-0.5')} />
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- step 3

/** The app a test capture defaults to: Notes when it runs, else the first running app a card could offer more than a look at. */
export function defaultTestApp(apps: readonly ComputerApp[]): ComputerApp | undefined {
  const usable = apps.filter((a) => a.running && !a.policy.never && a.policy.ceiling?.level !== 'see');
  return usable.find((a) => a.app.bundleId.toLowerCase() === 'com.apple.notes') ?? usable[0];
}

function TestStep({ state, onBack }: { state: ComputerState; onBack(): void }) {
  const { finishing, finish } = useFinish();
  const [apps, setApps] = useState<ComputerApp[]>();
  const [bundleId, setBundleId] = useState<string>();
  // The picture lives in this component's state only: never stored, gone when the page closes (plan §6.4).
  const [capture, setCapture] = useState<{ bundleId: string; result?: ComputerTestCapture; error?: string }>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    api.computer.apps().then((a) => {
      if (!live) return;
      setApps(a);
      setBundleId((b) => b ?? defaultTestApp(a)?.app.bundleId);
    }, (err) => live && setCapture({ bundleId: '', error: errorMessage(err) }));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!bundleId) return;
    let live = true;
    setCapture({ bundleId });
    api.computer.testCapture(bundleId).then(
      (result) => live && setCapture({ bundleId, result }),
      (err) => live && setCapture({ bundleId, error: errorMessage(err) }),
    );
    return () => {
      live = false;
    };
  }, [bundleId, attempt]);

  const usable = useMemo(() => (apps ?? []).filter((a) => a.running && !a.policy.never), [apps]);
  const app = usable.find((a) => a.app.bundleId === bundleId)?.app;
  const result = capture && capture.bundleId === bundleId ? capture.result : undefined;
  const error = capture?.bundleId === bundleId || capture?.bundleId === '' ? capture?.error : undefined;

  return (
    <div>
      <Heading step={3} optional title="This is exactly what Claude would see">
        A test capture of <b className="font-semibold text-text">{app?.name ?? 'an app'}</b>. It stays on this Mac and is gone when you close this page.
      </Heading>
      <div className="mt-5 grid grid-cols-[1.5fr_1fr] gap-4.5">
        <div
          className="relative h-[330px] overflow-hidden rounded-[12px] border-2 border-primary bg-[repeating-linear-gradient(135deg,#1b1d22_0_9px,#202329_9px_18px)] light:bg-[repeating-linear-gradient(135deg,#e9e9e5_0_9px,#f1f1ee_9px_18px)]"
          aria-busy={!result && !error}
          data-testid="computer-test-capture"
        >
          {result ? (
            <img
              src={result.dataUrl}
              alt={`Test screenshot of ${result.app.name}, ${result.width} × ${result.height} pixels`}
              className="absolute inset-0 size-full object-contain p-3"
              draggable={false}
            />
          ) : error ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-8 text-center" role="alert">
              <TriangleAlert size={20} aria-hidden className="text-warning" />
              <p className="text-[12.5px] text-text">{error}</p>
              {bundleId && (
                <Button size="sm" variant="secondary" icon={RotateCw} onClick={() => setAttempt((n) => n + 1)}>
                  Try again
                </Button>
              )}
            </div>
          ) : (
            <div className="absolute inset-0 flex items-center justify-center gap-2 text-[12.5px] text-text-3"><Spinner size={14} />Taking a test screenshot…</div>
          )}
          <span className="absolute top-2.5 left-2.5 inline-flex h-6 items-center gap-1.5 rounded-[7px] bg-primary px-2.5 text-[11.5px] font-[650] text-on-primary">
            <Eye size={13} aria-hidden />Captured: {app?.name ?? '…'}
          </span>
          <span className="absolute right-2.5 bottom-2.5 inline-flex h-[22px] items-center rounded-chip border border-border bg-surface-2 px-2 text-[11px] font-medium text-text-2">
            Everything striped was left out
          </span>
        </div>
        <div className="flex flex-col gap-2.5">
          <CheckCard ok={!!result} title={app ? `Only ${possessive(app.name)} window` : 'Only one app’s window'}>
            The menu bar, the Dock, MuxCode and every other app were left out.
          </CheckCard>
          <CheckCard ok={!!result} title={result ? `Scaled to ${result.width} × ${result.height}` : 'Scaled for Claude'}>
            The size Claude receives. Nothing is sent now.
          </CheckCard>
          <CheckCard info title="Real screenshots do leave your Mac">
            When Claude takes one, it goes to Claude with the conversation and stays in its transcript.
          </CheckCard>
          <div data-testid="computer-test-with">
            <Select
              aria-label="Test with"
              value={bundleId}
              placeholder={apps ? 'No app to test with' : 'Finding running apps…'}
              disabled={usable.length === 0}
              onValueChange={setBundleId}
              options={usable.map((a) => ({ value: a.app.bundleId, label: `Test with: ${a.app.name}`, textValue: a.app.name, leading: <AppIcon app={a.app} size={16} /> }))}
            />
          </div>
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-2.5">
        <Button size="lg" variant="secondary" icon={ArrowLeft} onClick={onBack}>Back</Button>
        <span className="flex-1" />
        {state.setupDone && <span className="text-[12px] text-text-3">Set up already · this checks it again</span>}
        {/* The picture is optional: Finish waits for Screen Recording (as step 2's does), not for the test. */}
        <Button size="lg" variant="primary" loading={finishing} disabled={state.screenRecording !== 'granted'} onClick={() => void finish()} data-testid="computer-setup-finish">
          Finish set-up
        </Button>
      </div>
    </div>
  );
}

/** "Notes’", "Figma’s". */
const possessive = (name: string) => (name.endsWith('s') ? `${name}’` : `${name}’s`);

function CheckCard({ ok, info, title, children }: { ok?: boolean; info?: boolean; title: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-[10px] border border-border bg-surface p-3">
      {info ? <Info size={16} aria-hidden className="mt-px shrink-0 text-text-3" />
        : ok ? <CircleCheck size={16} aria-hidden className="mt-px shrink-0 text-success" />
        : <Spinner size={16} className="mt-px text-text-3" />}
      <div>
        <div className="text-[12.5px] font-semibold text-text">{title}</div>
        <div className="mt-0.5 text-[11.5px] leading-[1.45] text-text-3">{children}</div>
      </div>
    </div>
  );
}
