// First launch, step 1: "Let's set up MuxCode" (DESIGN §6.5, A AmE5L, whose "…your workspace" R1 rewords; detail lines from C mprF0).
// Checklist of Claude Code, one row per detected Claude account, Git identity and projects, with "Show advanced details"
// (config paths, binary, keychain items, warnings). Scanning shows skeleton rows, then the checkmarks arrive one by one.
// With a grok resolved (ScanResult.grokBinary) a "Grok Build CLI" row follows the Claude ones and, once a grok is found, the
// Grok accounts rows: ~/.grok and an exported GROK_HOME are only stat'ed during the scan, and read when imported (grok design D15).

import {
  AlertTriangle, Check, ChevronRight, CircleAlert, FolderGit2, GitBranch, KeyRound, RotateCw, SquareTerminal, UserRound,
} from 'lucide-react';
import type { Project, ScanCandidate, ScanResult } from '@shared/models';
import { providerOf } from '@shared/providers';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatClock, timeAgo } from '../../lib/format';
import { useAppStore } from '../../state/appStore';
import { addProjectPath } from '../home/projectActions';
import {
  candidateMeta, candidateStatus, middleEllipsis, originLabel, tildify, useSetupStore,
} from '../../state/setupStore';
import { Badge, type Tone } from '../ui/Badge';
import { Button } from '../ui/Button';
import { CheckList, CheckRow, CheckStatusBadge } from '../ui/CheckRow';
import { ClaudeMark, EmptyState, Skeleton } from '../ui/Surfaces';
import { DetailLine, LockNote, StepHeading, useEnterKey, useFocusOnMount, useProgressiveReveal } from './parts';

const BINARY_SOURCE: Record<ScanResult['binary']['source'], string> = {
  bundled: 'Bundled with MuxCode',
  system: 'Installed on this Mac',
  custom: 'Custom path',
  env: 'From MUXCODE_CLAUDE_BIN',
};

const toneOf = (t: 'success' | 'warning' | 'neutral' | 'error'): Tone => t;

/** Row title/detail/meta in the AmE5L sizes: title 13.5/600, detail 12 text-3, mono meta 10.5. */
const Title = ({ children }: { children: ReactNode }) => <span className="text-[13.5px]">{children}</span>;
const Detail = ({ children }: { children: ReactNode }) => <span className="text-text-3">{children}</span>;
const Meta = ({ children }: { children: ReactNode }) => <span className="text-[10.5px]">{children}</span>;

interface Row {
  id: string;
  icon: typeof SquareTerminal;
  title: ReactNode;
  detail: ReactNode;
  meta?: ReactNode;
  badge: ReactNode;
}

function accountBadge(c: ScanCandidate, candidates: ScanCandidate[]): ReactNode {
  const s = candidateStatus(c, candidates);
  if (c.status === 'ready' && !c.duplicateOfKey) return <CheckStatusBadge status="found" />;
  if (c.status === 'needs_signin') return <CheckStatusBadge status="needs_signin" />;
  if (c.status === 'error') return <CheckStatusBadge status="error" />;
  return (
    <Badge variant="found" tone={toneOf(s.tone)} icon={s.tone === 'warning' ? AlertTriangle : undefined}>
      {s.label}
    </Badge>
  );
}

function buildRows(scan: ScanResult, home: string | undefined, projectsOpts?: { addedProject?: Project; onPickFolder?: () => void }): Row[] {
  const b = scan.binary;
  const rows: Row[] = [
    {
      id: 'claude-code',
      icon: SquareTerminal,
      title: 'Claude Code',
      detail: b.version ? `${BINARY_SOURCE[b.source]} · ${middleEllipsis(tildify(b.path, home), 48)}` : `Couldn't run ${middleEllipsis(tildify(b.path, home), 48)}`,
      meta: b.version ? `v${b.version}` : undefined,
      badge: !b.version
        ? <CheckStatusBadge status="error" />
        : b.warning
          ? <Badge variant="found" tone="warning" icon={AlertTriangle}>Check details</Badge>
          : <CheckStatusBadge status="found" />,
    },
  ];

  const claude = scan.candidates.filter((c) => providerOf(c) === 'claude');
  if (claude.length === 0) {
    rows.push({
      id: 'accounts',
      icon: UserRound,
      title: 'Claude accounts',
      detail: 'No signed-in Claude Code profile found. You can sign in on the next step.',
      badge: <CheckStatusBadge status="missing" />,
    });
  }
  for (const c of claude) {
    rows.push({
      id: `account:${c.key}`,
      icon: UserRound,
      title: c.identity.email ?? c.authStatus?.email ?? c.proposedAlias,
      detail: originLabel(c, home),
      meta: candidateMeta(c) || undefined,
      badge: accountBadge(c, scan.candidates),
    });
  }

  if (scan.grokBinary) rows.push(...grokRows(scan, home));
  if (scan.copilotBinary) rows.push(...copilotRows(scan, home));
  if (scan.codexBinary) rows.push(...codexRows(scan, home));

  const g = scan.git;
  const identity = [g.userName, g.userEmail].filter(Boolean).join(' · ');
  rows.push({
    id: 'git',
    icon: GitBranch,
    title: 'Git',
    detail: !g.installed ? 'Git is not installed. Install the Xcode Command Line Tools to commit from MuxCode.' : identity || 'Installed, but no global user.name or user.email',
    meta: g.installed && g.version ? `git ${g.version}` : undefined,
    badge: !g.installed ? <CheckStatusBadge status="missing" /> : identity ? <CheckStatusBadge status="found" /> : <Badge variant="found" tone="warning" icon={AlertTriangle}>No identity</Badge>,
  });

  const count = scan.recentRepos.length;
  const added = projectsOpts?.addedProject;
  if (added) {
    // The user picked a folder here even though the scan found none in the usual roots.
    rows.push({ id: 'projects', icon: FolderGit2, title: 'Projects', detail: `Added ${added.name}`, badge: <CheckStatusBadge status="found" /> });
  } else if (count > 0) {
    rows.push({
      id: 'projects', icon: FolderGit2, title: 'Projects', detail: 'Recently used repositories',
      meta: `${count} in ${tildify(scan.reposRoot, home) || 'your folders'}`,
      badge: <CheckStatusBadge status="found" />,
    });
  } else {
    // No repos in the default roots: offer to pick a folder instead of a dead-end "not found" (owner feedback).
    rows.push({
      id: 'projects',
      icon: FolderGit2,
      title: 'Projects',
      detail: (
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          No repositories in your usual project folders.
          {projectsOpts?.onPickFolder && (
            <button type="button" onClick={projectsOpts.onPickFolder} className="font-medium text-primary underline-offset-2 hover:underline">
              Choose a folder…
            </button>
          )}
        </span>
      ),
      badge: <CheckStatusBadge status="missing" />,
    });
  }
  return rows;
}

/** The Grok Build CLI and the Grok homes found (DESIGN §6.5; only with ScanResult.grokBinary). */
function grokRows(scan: ScanResult, home: string | undefined): Row[] {
  const b = scan.grokBinary!;
  const rows: Row[] = [{
    id: 'grok-cli',
    icon: SquareTerminal,
    title: 'Grok Build CLI',
    detail: b.path ? middleEllipsis(tildify(b.path, home), 56) : 'Not found. Install it with npm i -g @xai-official/grok to add Grok accounts.',
    meta: b.version ? `v${b.version}` : undefined,
    badge: !b.path
      ? <CheckStatusBadge status="missing" />
      : b.warning
        ? <Badge variant="found" tone="warning" icon={AlertTriangle}>Check details</Badge>
        : <CheckStatusBadge status="found" />,
  }];
  // Without a grok no Grok home is offered (importing one runs grok): the CLI row above says what to install.
  if (!b.path) return rows;
  const grok = scan.candidates.filter((c) => providerOf(c) === 'grok');
  if (grok.length === 0) {
    rows.push({ id: 'grok-accounts', icon: UserRound, title: 'Grok accounts', detail: 'No signed-in Grok home found.', badge: <CheckStatusBadge status="missing" /> });
  }
  for (const c of grok) {
    rows.push({
      id: `account:${c.key}`,
      icon: UserRound,
      title: 'Grok account',
      detail: `${originLabel(c, home)} · checked when imported`,
      meta: candidateMeta(c) || undefined,
      badge: <CheckStatusBadge status="found" />,
    });
  }
  return rows;
}

/** The GitHub Copilot CLI and any Copilot homes the scan already attached (only with ScanResult.copilotBinary). */
function copilotRows(scan: ScanResult, home: string | undefined): Row[] {
  const b = scan.copilotBinary!;
  const rows: Row[] = [{
    id: 'copilot-cli',
    icon: SquareTerminal,
    title: 'GitHub Copilot CLI',
    detail: b.path ? middleEllipsis(tildify(b.path, home), 56) : 'Not found. Install GitHub Copilot CLI to add Copilot accounts.',
    meta: b.version ? `v${b.version}` : undefined,
    badge: !b.path
      ? <CheckStatusBadge status="missing" />
      : b.warning
        ? <Badge variant="found" tone="warning" icon={AlertTriangle}>Check details</Badge>
        : <CheckStatusBadge status="found" />,
  }];
  const copilot = scan.candidates.filter((c) => providerOf(c) === 'copilot');
  // No CLI and no homes the scan attached: the CLI row says what to install. Do not read a home's files from here.
  if (!b.path && copilot.length === 0) return rows;
  if (copilot.length === 0) {
    rows.push({ id: 'copilot-accounts', icon: UserRound, title: 'Copilot accounts', detail: 'No signed-in Copilot home found.', badge: <CheckStatusBadge status="missing" /> });
  }
  for (const c of copilot) {
    rows.push({
      id: `account:${c.key}`,
      icon: UserRound,
      title: 'Copilot home',
      detail: `${originLabel(c, home)} · checked when imported`,
      meta: candidateMeta(c) || undefined,
      badge: <CheckStatusBadge status="found" />,
    });
  }
  return rows;
}

/** The OpenAI Codex CLI and any Codex homes the scan already attached (only with ScanResult.codexBinary). */
function codexRows(scan: ScanResult, home: string | undefined): Row[] {
  const b = scan.codexBinary!;
  const rows: Row[] = [{
    id: 'codex-cli',
    icon: SquareTerminal,
    title: 'OpenAI Codex CLI',
    detail: b.path ? middleEllipsis(tildify(b.path, home), 56) : 'Not found. Install the Codex CLI to add Codex accounts.',
    meta: b.version ? `v${b.version}` : undefined,
    badge: !b.path
      ? <CheckStatusBadge status="missing" />
      : b.warning
        ? <Badge variant="found" tone="warning" icon={AlertTriangle}>Check details</Badge>
        : <CheckStatusBadge status="found" />,
  }];
  const codex = scan.candidates.filter((c) => providerOf(c) === 'codex');
  // No CLI and no homes the scan attached: the CLI row says what to install. Do not read a home's files from here.
  if (!b.path && codex.length === 0) return rows;
  if (codex.length === 0) {
    rows.push({ id: 'codex-accounts', icon: UserRound, title: 'Codex accounts', detail: 'No signed-in Codex home found.', badge: <CheckStatusBadge status="missing" /> });
  }
  for (const c of codex) {
    rows.push({
      id: `account:${c.key}`,
      icon: UserRound,
      title: 'Codex home',
      detail: `${originLabel(c, home)} · checked when imported`,
      meta: candidateMeta(c) || undefined,
      badge: <CheckStatusBadge status="found" />,
    });
  }
  return rows;
}

const SKELETON_ROWS: { id: string; icon: Row['icon']; title: string }[] = [
  { id: 'claude-code', icon: SquareTerminal, title: 'Claude Code' },
  { id: 'accounts', icon: UserRound, title: 'Claude accounts' },
  { id: 'git', icon: GitBranch, title: 'Git' },
  { id: 'projects', icon: FolderGit2, title: 'Projects' },
];

export function DiscoveryStep() {
  const scanStatus = useSetupStore((s) => s.scanStatus);
  const scan = useSetupStore((s) => s.scan);
  const scanError = useSetupStore((s) => s.scanError);
  const advancedOpen = useSetupStore((s) => s.advancedOpen);
  const scanRevealed = useSetupStore((s) => s.scanRevealed);
  const markScanRevealed = useSetupStore((s) => s.markScanRevealed);
  const startScan = useSetupStore((s) => s.startScan);
  const setAdvancedOpen = useSetupStore((s) => s.setAdvancedOpen);
  const continueFromDiscovery = useSetupStore((s) => s.continueFromDiscovery);
  const setStep = useSetupStore((s) => s.setStep);
  const home = useAppStore((s) => s.appInfo?.home);
  const headingRef = useFocusOnMount<HTMLHeadingElement>();

  useEffect(() => {
    void startScan();
  }, [startScan]);

  // When the scan finds no repos in the usual roots, the Projects row offers a folder picker. Add it without navigating (onboarding
  // is still in progress) and reflect it in the row; the project shows on Home once setup finishes.
  const [addedProject, setAddedProject] = useState<Project>();
  const pickFolder = useCallback(async () => {
    let dir: string | null;
    try {
      dir = await api.app.pickDirectory();
    } catch (err) {
      useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't open the folder picker", detail: errorMessage(err) });
      return;
    }
    if (!dir) return;
    const project = await addProjectPath(dir, { navigate: false });
    if (project) setAddedProject(project);
  }, []);

  const rows = scan && scanStatus === 'ready' ? buildRows(scan, home, { addedProject, onPickFolder: pickFolder }) : [];
  // Checkmarks arrive one by one the first time a scan result is shown; coming back to this step (or a reload, which restores the
  // scan from sessionStorage) shows them at once.
  const revealed = useProgressiveReveal(rows.length, scanStatus === 'ready', scan && scanRevealed ? 0 : undefined);
  const done = scanStatus === 'ready' && revealed >= rows.length;
  useEffect(() => {
    if (done && scan) markScanRevealed();
  }, [done, scan, markScanRevealed]);
  useEnterKey(continueFromDiscovery, done);

  return (
    <section aria-labelledby="onboarding-discovery-title" className="flex w-full max-w-[680px] flex-col gap-7 animate-fade-in">
      <span className="flex size-11 items-center justify-center">
        <ClaudeMark size={44} />
      </span>
      <StepHeading ref={headingRef} size="lg" title={<span id="onboarding-discovery-title">Let's set up MuxCode</span>}>
        {scanStatus === 'scanning' || scanStatus === 'idle'
          ? 'Checking this machine for an existing Claude Code configuration, your Claude accounts, Git and recent projects. Everything below stays local.'
          : 'We checked this machine for an existing Claude Code configuration, your Claude accounts, Git and recent projects. Everything below stays local.'}
      </StepHeading>

      <CheckList className="rounded-modal">
        {scanStatus === 'error' ? (
          <EmptyState
            size="sm"
            tone="error"
            icon={CircleAlert}
            title="Couldn't check this machine"
            className="py-8"
            action={
              <>
                <Button variant="secondary" icon={RotateCw} onClick={() => void startScan({ force: true })}>Try again</Button>
                <Button variant="ghost" onClick={() => setStep('connect')}>Sign in instead</Button>
              </>
            }
          >
            <span className="selectable font-mono text-[11px] break-words">{scanError}</span>
          </EmptyState>
        ) : scanStatus !== 'ready' ? (
          SKELETON_ROWS.map((r) => (
            <CheckRow
              key={r.id}
              icon={r.icon}
              title={<Title>{r.title}</Title>}
              detail={<Skeleton width={r.id === 'accounts' ? 220 : 170} height={9} className="mt-1.5" />}
              status="loading"
            />
          ))
        ) : (
          rows.map((r, i) => (
            <CheckRow
              key={r.id}
              icon={r.icon}
              title={<Title>{r.title}</Title>}
              detail={<Detail>{r.detail}</Detail>}
              meta={r.meta ? <Meta>{r.meta}</Meta> : undefined}
              trailing={i < revealed ? <span className="flex animate-fade-in">{r.badge}</span> : <CheckStatusBadge status="loading" />}
            />
          ))
        )}
        {scanStatus !== 'error' && (
          <AdvancedToggle open={advancedOpen} disabled={scanStatus !== 'ready'} onToggle={() => setAdvancedOpen(!advancedOpen)} />
        )}
        {advancedOpen && scan && scanStatus === 'ready' && <AdvancedDetails scan={scan} home={home} />}
      </CheckList>
      <p className="sr-only" role="status">
        {scanStatus === 'ready' ? (done ? 'Check finished' : '') : scanStatus === 'error' ? 'Check failed' : 'Checking this machine'}
      </p>

      <div className="flex flex-wrap items-center gap-2.5">
        <Button variant="primary" size="lg" shortcut="↵" disabled={scanStatus === 'scanning' || scanStatus === 'idle' || (scanStatus === 'ready' && !done)} onClick={continueFromDiscovery}>
          Continue
        </Button>
        <Button
          variant="ghost"
          size="lg"
          className="border border-border"
          disabled={scanStatus !== 'ready'}
          aria-expanded={advancedOpen}
          aria-controls="onboarding-advanced"
          onClick={() => {
            setAdvancedOpen(true);
            requestAnimationFrame(() => document.getElementById('onboarding-advanced')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
          }}
        >
          Review detected setup
        </Button>
        <LockNote className="ml-auto">Credentials stay in the macOS Keychain, managed by Claude Code</LockNote>
      </div>
    </section>
  );
}

function AdvancedToggle({ open, disabled, onToggle }: { open: boolean; disabled: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={disabled}
      aria-expanded={open}
      aria-controls="onboarding-advanced"
      className={cn(
        'group flex h-10 w-full items-center gap-2 bg-inset px-4 text-left transition-colors duration-150 hover:bg-surface-2 light:hover:bg-surface-3 disabled:opacity-60',
        'focus-visible:outline-offset-[-2px]',
      )}
    >
      <ChevronRight size={13} strokeWidth={2} aria-hidden className={cn('shrink-0 text-text-4 transition-transform duration-150', open && 'rotate-90')} />
      <span className="min-w-0 flex-1 truncate text-[11.5px] text-text-3 group-hover:text-text-2">{open ? 'Hide advanced details' : 'Show advanced details'}</span>
      <span aria-hidden className="hidden truncate text-[10.5px] text-text-4 sm:block">config paths, versions, shell environment</span>
    </button>
  );
}

/** Flags shown as chips when set (the sentences come from ScanCandidate.warnings, so they are not repeated here). */
const FLAG_LABELS: { key: keyof ScanCandidate['flags']; label: string; tone: Tone }[] = [
  { key: 'keychainItem', label: 'Keychain item', tone: 'success' },
  { key: 'plaintextCredentials', label: 'Plaintext credentials', tone: 'warning' },
  { key: 'apiKeyOverride', label: 'API key override', tone: 'warning' },
  { key: 'policyLimits', label: 'Org policy', tone: 'neutral' },
];

function AdvancedDetails({ scan, home }: { scan: ScanResult; home: string | undefined }) {
  const startScan = useSetupStore((s) => s.startScan);
  const b = scan.binary;
  return (
    <div id="onboarding-advanced" className="flex flex-col gap-4 bg-inset px-4 pt-3 pb-4 animate-fade-in">
      <AdvancedSection title="Claude Code">
        <dl>
          <DetailLine label="Binary">{b.path}</DetailLine>
          <DetailLine label="Version">{b.version ?? 'unknown'}</DetailLine>
          <DetailLine label="Source" mono={false}>{BINARY_SOURCE[b.source]}</DetailLine>
          {b.systemPath && <DetailLine label="On your PATH">{`${tildify(b.systemPath, home)}${b.systemVersion ? ` · ${b.systemVersion}` : ''}`}</DetailLine>}
        </dl>
        {b.warning && <Warning>{b.warning}</Warning>}
      </AdvancedSection>

      {scan.candidates.map((c) => (
        <AdvancedSection
          key={c.key}
          title={<span className="font-mono normal-case tracking-normal text-text-2">{c.proposedAlias}</span>}
          aside={<Badge tone={toneOf(candidateStatus(c, scan.candidates).tone)}>{candidateStatus(c, scan.candidates).label}</Badge>}
        >
          <dl>
            <DetailLine label="Config directory">{c.configDir === null ? 'CLAUDE_CONFIG_DIR unset (~/.claude)' : c.configDir}</DetailLine>
            <DetailLine label="Keychain item">{c.keychainService}</DetailLine>
            <DetailLine label="Found via" mono={false}>{c.origins.length ? c.origins.map((o) => originText(o, home)).join(', ') : 'Directory scan'}</DetailLine>
            {c.authStatus && (
              <DetailLine label="auth status">
                {c.authStatus.loggedIn
                  ? ['signed in', c.authStatus.authMethod, c.authStatus.subscriptionType, c.authStatus.orgName].filter(Boolean).join(' · ')
                  : `signed out${c.authStatus.error ? ` · ${c.authStatus.error}` : ''}`}
              </DetailLine>
            )}
            <DetailLine label="Sessions" mono={false}>
              {c.sessionCount}
              {c.newestSessionAt ? ` · last ${timeAgo(c.newestSessionAt, Date.now(), 'long')}` : ''}
            </DetailLine>
          </dl>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {FLAG_LABELS.filter((f) => c.flags[f.key]).map((f) => (
              <Badge key={f.key} tone={f.tone} icon={f.key === 'keychainItem' ? Check : undefined}>{f.label}</Badge>
            ))}
            {!c.flags.keychainItem && <Badge tone="neutral" icon={KeyRound}>No keychain item</Badge>}
          </div>
          {c.warnings.map((w) => <Warning key={w}>{w}</Warning>)}
        </AdvancedSection>
      ))}

      <AdvancedSection title="Keychain">
        {scan.orphanKeychainServices.length === 0 ? (
          <p className="text-[12px] text-text-3">No orphaned Claude Code keychain items.</p>
        ) : (
          <>
            <p className="text-[12px] text-text-3">These items match no profile on this Mac. MuxCode only reads their names and never touches them.</p>
            <ul className="mt-1.5 flex flex-col gap-1">
              {scan.orphanKeychainServices.map((s) => (
                <li key={s} className="selectable font-mono text-[11px] text-text-2">{s}</li>
              ))}
            </ul>
          </>
        )}
      </AdvancedSection>

      <AdvancedSection title="Git and projects">
        <dl>
          <DetailLine label="Git">{scan.git.installed ? `git ${scan.git.version ?? ''}`.trim() : 'not installed'}</DetailLine>
          {scan.git.userName && <DetailLine label="user.name">{scan.git.userName}</DetailLine>}
          {scan.git.userEmail && <DetailLine label="user.email">{scan.git.userEmail}</DetailLine>}
          <DetailLine label="Projects folder">{scan.reposRoot ?? 'none found'}</DetailLine>
        </dl>
      </AdvancedSection>

      <div className="flex items-center gap-2 border-t border-border-soft pt-3">
        <span className="flex-1 text-[11px] text-text-3">Checked at {formatClock(scan.scannedAt)}</span>
        <Button variant="ghost" size="sm" icon={RotateCw} onClick={() => void startScan({ force: true })}>
          Check again
        </Button>
      </div>
    </div>
  );
}

function originText(o: ScanCandidate['origins'][number], home: string | undefined): string {
  switch (o.kind) {
    case 'default':
      return 'default profile';
    case 'shellAlias':
      return `alias ${o.aliasName} (${tildify(o.file, home)}:${o.line})`;
    case 'discoveredDir':
      return 'directory on disk';
    case 'createdByApp':
      return 'created by MuxCode';
  }
}

function AdvancedSection({ title, aside, children }: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col">
      <div className="mb-1 flex min-h-5 items-center gap-2">
        <h3 className="type-section flex-1 truncate">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-snug text-warning-text">
      <AlertTriangle size={12} strokeWidth={2} aria-hidden className="mt-[2px] shrink-0 text-warning" />
      <span>{children}</span>
    </p>
  );
}
