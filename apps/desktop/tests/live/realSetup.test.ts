// Live check of MuxCode against the REAL Claude setup of this machine (CLAUDE.md "Real-account tests", ARCHITECTURE §0 rule 8).
// Runs only with MUXCODE_LIVE=1 (`npm run test:live`). It uses createServices() with the real HOME, the real login-shell env, the
// real keychain (attribute checks only), the resolved claude binary (never MUXCODE_CLAUDE_BIN) and a temp userData dir.
//
// What it does to real profiles (and nothing else):
// - `claude auth status` on existing profiles (the scan) and initialize + get_usage probes (no model calls);
// - three tiny `haiku` turns in a scratch git repo: a new session on the alias profile, a full-history fork onto the default profile
//   and a summary handoff back to the alias profile;
// - only with MUXCODE_LIVE_SONNET=1: two tiny Sonnet 5.5 turns (`--model sonnet`), one on the alias profile and one after a full-history
//   fork onto the default profile, for what only a real Sonnet 5.5 turn settles (TF 3.4: its org-locked thinking across organisations).
//   A profile whose settings.json has `"ultracode": true` runs its turn with ultracode, which MuxCode pairs with xhigh after the spawn
//   while the message is on its way (ARCHITECTURE §5.8): dearer than tiny, so each turn's level and ultracode go to diagnostics.json and a
//   shape-only line says when a turn ran with it;
// - at the end it deletes exactly what those turns created: `<profile>/projects/<slug of the scratch cwd>` plus
//   `file-history/<sid>`, `session-env/<sid>` and `tasks/<sid>` of the scratch session ids, in each imported profile.
//   The slug dir must not exist before the run, so nothing that predates the run is ever deleted.
// It never signs in or out, never installs shell aliases and never prints tokens, emails or organization names (assertions are
// shape-only: e.g. an email matches /@/). It leaves Grok alone: its services resolve no grok (so no `grok --version`, and the scan
// looks at no Grok home), as a test that names no grok gets none (ARCHITECTURE §0 rule 8); the Grok live tests are grokLive and grokCapture.
//
// Options (env):
// - MUXCODE_LIVE_CWD      scratch project dir (created, `git init`). Default: a new temp dir. Must be empty or a previous scratch dir.
// - MUXCODE_LIVE_LOG_DIR  writes diagnostics.json there (it holds real paths and account data: keep it outside the repo).
// - MUXCODE_LIVE_SONNET   `1` runs the Sonnet 5.5 case (f); without it that case is skipped and its facts stay unverified.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import type { Account, Conversation, LiveSessionState, Project, ScanCandidate, ScanResult } from '@shared/models';
import { providerOf } from '@shared/providers';
import { probeAccount } from '../../src/main/claude/probe';
import { fakeSecretCrypto } from '../setup/fakeSecrets';
import { fakeBrowserBindings } from '../setup/fakeBrowserBindings';
import { createServices, type ElectronBindings, type Services } from '../../src/main/services';
import { projectSlug } from '../../src/main/sessions/jsonl';
import { snapshotFromGetUsage } from '../../src/main/usage/UsageMonitor';
import { runConfig, runConfigNote } from './sessionDiag';
import { attachmentCount, forkTurnAttachments, forkTurnThinking, thinkingBlocks } from './transcriptDiag';

const LIVE = process.env.MUXCODE_LIVE === '1';
const SONNET = process.env.MUXCODE_LIVE_SONNET === '1';
const MODEL = 'haiku';
/** What the `sonnet` row runs on the pinned CLI 2.1.284 (TF 5.6). */
const SONNET_5_5 = 'claude-sonnet-5-5';
/**
 * The title line of the warning 2.1.284 adds when a Sonnet 5.5 session's thinking came from another organisation (TF 3.4): the body
 * follows a newline, so the warning is matched on this line alone.
 */
const ORG_THINKING_WARNING = "Claude can't use thinking from another organization";
const CODEWORD = 'PAPAYA-42';
const TURN_TIMEOUT_MS = 150_000;
const SCRATCH_MARKER = '.muxcode-live-scratch';
/** Per-session entries the CLI writes outside `projects/` (TF 3.1) that this test removes for its own session ids. */
const SESSION_KEYED_DIRS = ['file-history', 'session-env', 'tasks'] as const;
/** Profile dirs listed (names only) before and after, for the diagnostics and the leftover check. */
const LISTED_DIRS = ['projects', 'file-history', 'session-env', 'tasks', 'sessions', 'debug', 'todos', 'shell-snapshots', 'plans'] as const;

const home = os.homedir();
const timings: Record<string, number> = {};
const diag: Record<string, unknown> = { timings };

let services: Services | undefined;
let api: MuxHandlers;
let userData = '';
let scratch = '';
let scratchCreatedHere = false;
let realScratch = '';
let slug = '';
let events: MuxEvent[] = [];
let scan: ScanResult;
let personal: Account;       // default profile (configDir null)
let aliased: Account;        // the first ready CLAUDE_CONFIG_DIR profile launched by a shell alias
let conv: Conversation;
let project: Project;
const sessionIds = new Set<string>();
const profileDirs = new Set<string>();       // absolute profile dirs whose scratch slug this run owns
let listingsBefore: Record<string, Record<string, string[]>> = {};
let cleanedUp = false;

function electron(): ElectronBindings {
  return {
    appVersion: 'live', platform: process.platform,
    openExternal: async () => { throw new Error('the live test never opens links (no sign-in)'); },
    pickDirectory: async () => null,
    revealPath: () => undefined,
    copyText: () => undefined,
    trashItem: async () => { throw new Error('the live test never deletes files'); },
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  };
}

function profileDir(configDir: string | null): string {
  return configDir ?? path.join(home, '.claude');
}

function listing(dir: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const sub of LISTED_DIRS) {
    try {
      out[sub] = fs.readdirSync(path.join(dir, sub)).sort();
    } catch {
      out[sub] = [];
    }
  }
  return out;
}

async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    return await fn();
  } finally {
    timings[name] = Date.now() - t0;
  }
}

async function waitFor<T>(fn: () => T | undefined | null | false, what: string, timeoutMs: number): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

function lastState(conversationId: string): LiveSessionState | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'session.state' && e.state.conversationId === conversationId) return e.state;
  }
  return undefined;
}

function turnResultIds(conversationId: string): Set<string> {
  const ids = new Set<string>();
  for (const e of events) {
    if (e.type !== 'session.items' || e.conversationId !== conversationId) continue;
    for (const i of e.items) if (i.kind === 'turn_result') ids.add(i.id);
  }
  return ids;
}

/** Waits for a turn_result that was not in `before` and an idle phase; fails fast on error/limited. */
async function waitForTurn(conversationId: string, before: Set<string>, what: string): Promise<void> {
  await waitFor(() => {
    const state = lastState(conversationId);
    if (state && (state.phase === 'error' || state.phase === 'limited')) {
      throw new Error(`${what}: session phase ${state.phase}${state.lastError ? ` (${state.lastError})` : ''}`);
    }
    const done = [...turnResultIds(conversationId)].some((id) => !before.has(id));
    return done && state?.phase === 'idle';
  }, what, TURN_TIMEOUT_MS);
}

function assistantText(items: ChatItem[], segmentIndex: number): string {
  return items
    .filter((i): i is Extract<ChatItem, { kind: 'assistant_text' }> => i.kind === 'assistant_text' && i.segmentIndex === segmentIndex && !i.parentToolUseId)
    .map((i) => i.text)
    .join('\n')
    .trim();
}

/** uuids of transcript `user` records whose text contains `needle`. */
function userRecordUuids(transcript: string, needle: string): string[] {
  const out: string[] = [];
  for (const line of fs.readFileSync(transcript, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line) as { type?: string; uuid?: string; message?: { content?: unknown } };
      if (r.type === 'user' && typeof r.uuid === 'string' && JSON.stringify(r.message?.content ?? '').includes(needle)) out.push(r.uuid);
    } catch {
      /* partial line */
    }
  }
  return out;
}

function recordSessionIds(c: Conversation | undefined): void {
  for (const s of c?.segments ?? []) {
    sessionIds.add(s.claudeSessionId);
    profileDirs.add(profileDir(s.configDir));
  }
}

/** Removes exactly what the scratch sessions created in real profiles, then the temp app data. Idempotent. */
async function cleanup(): Promise<Record<string, unknown>> {
  if (cleanedUp) return (diag.cleanup as Record<string, unknown>) ?? {};
  cleanedUp = true;
  const report: { removed: string[]; leftovers: string[]; errors: string[] } = { removed: [], leftovers: [], errors: [] };
  if (services) {
    recordSessionIds(conv ? services.store.getConversation(conv.id) : undefined);
    await services.dispose().catch((e) => report.errors.push(`dispose: ${String(e)}`));
    // §0 rule 6: nothing may still hold a scratch session when its files go.
    const holders = await Promise.all([...sessionIds].map((sid) => services!.index.findLiveHolders(sid)));
    if (holders.some((h) => h.length)) report.errors.push('a scratch session still had a live process after dispose');
  }
  if (!slug) return report;
  const addedEntries: Record<string, Record<string, string[]>> = {};
  diag.profileEntriesAddedDuringRun = addedEntries;
  for (const dir of profileDirs) {
    const slugDir = path.join(dir, 'projects', slug);
    // Every session under the scratch slug is this run's (the slug dir did not exist before): include ids the store never saw.
    try {
      for (const f of fs.readdirSync(slugDir)) if (f.endsWith('.jsonl')) sessionIds.add(f.slice(0, -'.jsonl'.length));
    } catch {
      /* not created in this profile */
    }
  }
  for (const dir of profileDirs) {
    const targets = [path.join(dir, 'projects', slug)];
    for (const sid of sessionIds) for (const sub of SESSION_KEYED_DIRS) targets.push(path.join(dir, sub, sid));
    for (const t of targets) {
      if (!fs.existsSync(t)) continue;
      try {
        fs.rmSync(t, { recursive: true, force: true });
        report.removed.push(t);
      } catch (e) {
        report.errors.push(`${t}: ${String(e)}`);
      }
    }
    // Leftover check: any listed entry that still names the scratch slug or a scratch session id.
    const after = listing(dir);
    for (const sub of LISTED_DIRS) {
      for (const name of after[sub]!) {
        if (name === slug || name.startsWith(`${slug}-`) || [...sessionIds].some((sid) => name.includes(sid))) report.leftovers.push(path.join(dir, sub, name));
      }
    }
    const before = listingsBefore[dir];
    if (before) {
      // Diagnostics only: other Claude Code sessions of the user may add entries while the test runs.
      const added: Record<string, string[]> = {};
      for (const sub of LISTED_DIRS) {
        const names = after[sub]!.filter((n) => !before[sub]!.includes(n));
        if (names.length) added[sub] = names;
      }
      addedEntries[dir] = added;
    }
  }
  if (userData) fs.rmSync(userData, { recursive: true, force: true });
  if (scratch && scratchCreatedHere) fs.rmSync(scratch, { recursive: true, force: true });
  diag.cleanup = { ...report, sessionIds: [...sessionIds], userDataRemoved: userData ? !fs.existsSync(userData) : true };
  return diag.cleanup as Record<string, unknown>;
}

describe.skipIf(!LIVE)('live: the real Claude setup of this machine', () => {
  beforeAll(async () => {
    // Real accounts only: no fake binary, no temp HOME.
    delete process.env.MUXCODE_CLAUDE_BIN;
    delete process.env.MUXCODE_HOME;
    delete process.env.MUXCODE_KEYCHAIN_FILE;

    const requested = process.env.MUXCODE_LIVE_CWD;
    if (requested) {
      if (!path.isAbsolute(requested)) throw new Error('MUXCODE_LIVE_CWD must be an absolute path');
      fs.mkdirSync(requested, { recursive: true });
      const entries = fs.readdirSync(requested).filter((n) => n !== '.git' && n !== SCRATCH_MARKER && n !== 'README.md');
      if (entries.length) throw new Error('MUXCODE_LIVE_CWD must be an empty scratch dir (or one this test created)');
      scratch = requested;
    } else {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-live-proj-'));
      scratchCreatedHere = true;
    }
    fs.writeFileSync(path.join(scratch, SCRATCH_MARKER), 'MuxCode live test scratch project\n');
    fs.writeFileSync(path.join(scratch, 'README.md'), '# Live scratch\n');
    if (!fs.existsSync(path.join(scratch, '.git'))) execFileSync('git', ['init', '-q', scratch], { stdio: 'ignore' });
    realScratch = fs.realpathSync(scratch);
    slug = projectSlug(realScratch);

    userData = fs.mkdtempSync(path.join(os.tmpdir(), 'muxcode-live-userdata-'));
    const probeDir = path.join(userData, 'probe');
    const loginDir = path.join(userData, 'login');
    fs.mkdirSync(probeDir, { recursive: true });
    fs.mkdirSync(loginDir, { recursive: true, mode: 0o700 });

    // No grok: the real HOME would search the login-shell PATH and find the owner's (§5.3b `searchPath`).
    services = await timed('createServices', () => createServices({
      home, userData, electron: electron(), probeDir, loginDir, resolveGrokBinary: async () => ({ path: '', version: null, source: 'system' }),
    }));
    services.onEvent((e) => events.push(e));
    api = services.handlersFor('live');
    diag.binary = { source: services.binary().source, version: services.binary().version, hasPath: !!services.binary().path };
  });

  afterAll(async () => {
    await cleanup();
    const logDir = process.env.MUXCODE_LIVE_LOG_DIR;
    if (logDir) {
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(path.join(logDir, 'diagnostics.json'), `${JSON.stringify(diag, null, 2)}\n`);
    }
    // Shape-only summary (no emails, org names or paths).
    console.log('[live] timings (ms):', JSON.stringify(timings));
  });

  it('a) scan: the default profile and a shell-alias profile are ready, aliases proposed, git identity read', async () => {
    expect(services!.binary().path).not.toBe('');
    expect(services!.binary().source).not.toBe('env');
    scan = await timed('scan', () => api.setup.scan());
    expect(scan.candidates.filter((c) => providerOf(c) === 'grok')).toEqual([]);
    const ready = scan.candidates.filter((c) => providerOf(c) === 'claude' && c.status === 'ready');
    diag.scan = {
      candidates: scan.candidates.map((c) => ({ key: c.key, alias: c.proposedAlias, status: c.status, kind: c.kind, plan: c.planLabel, origins: c.origins.map((o) => o.kind), sessions: c.sessionCount })),
      orphanKeychainServices: scan.orphanKeychainServices.length, recentRepos: scan.recentRepos.length,
    };
    expect(ready.length).toBeGreaterThanOrEqual(2);

    const def = scan.candidates.find((c) => providerOf(c) === 'claude' && c.configDir === null);
    expect(def).toBeDefined();
    expect(def!).toMatchObject({ status: 'ready', proposedAlias: 'claude', exists: true });
    expect(def!.identity.email ?? def!.authStatus?.email ?? '').toMatch(/@/);

    const aliasProfiles = ready.filter((c): c is ScanCandidate & { configDir: string } =>
      c.configDir !== null && c.origins.some((o) => o.kind === 'shellAlias'));
    expect(aliasProfiles.length).toBeGreaterThanOrEqual(1);
    for (const c of aliasProfiles) {
      expect(path.isAbsolute(c.configDir)).toBe(true);
      expect(c.configDir.endsWith('/')).toBe(false);
      expect(c.configDir).not.toBe(path.join(home, '.claude'));
      const names = c.origins.flatMap((o) => (o.kind === 'shellAlias' ? [o.aliasName] : []));
      // A shell alias whose name another account already holds (an alias named `claude` on a second profile, beside the default's
      // `claude`) is proposed as the next free claude-<n> (naming.ts proposeAlias), never as a copy of the taken name.
      if (!names.includes(c.proposedAlias)) {
        expect(c.proposedAlias).toMatch(/^claude-\d+$/);
        expect(names.some((n) => scan.candidates.some((o) => o !== c && o.proposedAlias === n))).toBe(true);
      }
      expect(c.identity.email ?? c.authStatus?.email ?? '').toMatch(/@/);
    }
    expect(scan.git.installed).toBe(true);
    expect(scan.git.userName ?? '').toMatch(/\S/);

    const imported = await timed('importCandidates', () => api.setup.importCandidates([def!, aliasProfiles[0]!].map((c) => ({ key: c.key, alias: c.proposedAlias }))));
    await api.setup.completeOnboarding();
    personal = imported.find((a) => a.configDir === null)!;
    aliased = imported.find((a) => a.configDir === aliasProfiles[0]!.configDir)!;
    expect(personal.alias).toBe('claude');
    expect(aliased.alias).toBe(aliasProfiles[0]!.proposedAlias);
    expect(aliased.appOwned).toBe(false);
    // The run owns the scratch slug only if it did not exist before: never delete what predates it (checked before any dir is owned).
    for (const a of [personal, aliased]) {
      if (fs.existsSync(path.join(profileDir(a.configDir), 'projects', slug))) {
        throw new Error(`The scratch slug already exists in the ${a.alias} profile (an earlier live run?). Remove it first.`);
      }
    }
    for (const a of [personal, aliased]) profileDirs.add(profileDir(a.configDir));
    listingsBefore = Object.fromEntries([...profileDirs].map((d) => [d, listing(d)]));
    diag.accounts = [personal, aliased].map((a) => ({ alias: a.alias, kind: a.kind, plan: a.planLabel, status: a.status, shellAlias: a.shellAlias?.name }));
  });

  it('b) probes: initialize + get_usage return the account email and usage windows (no model call)', async () => {
    const probeCwd = path.join(userData, 'probe');
    const out: Record<string, unknown>[] = [];
    for (const a of [personal, aliased]) {
      const r = await timed(`probe:${a.alias}`, () => probeAccount({
        binary: services!.binary().path, configDir: a.configDir, baseEnv: { ...services!.baseEnv(), HOME: home }, cwd: probeCwd, usage: true,
      }));
      expect(r.ok, r.error).toBe(true);
      expect(r.account?.email ?? '').toMatch(/@/);
      expect(r.usage).toBeDefined();
      const snapshot = snapshotFromGetUsage(a.id, r.usage!, Date.now());
      expect(snapshot.windows.length).toBeGreaterThan(0);
      expect(snapshot.windows.some((w) => (w.key === 'five_hour' || w.key === 'seven_day') && typeof w.usedPct === 'number')).toBe(true);
      expect(r.models?.some((m) => m.value === MODEL)).toBe(true);
      // CLI 2.1.284 runs Sonnet 5.5 as the `sonnet` row (TF 5.6): the row says so on every account that lists it.
      const sonnetRow = r.models?.find((m) => m.value === 'sonnet');
      if (sonnetRow) expect(sonnetRow.resolvedModel).toBe(SONNET_5_5);

      // The service path (UsageMonitor -> probeAccount -> AccountService.applyProbeResult) fills usage state and models.
      const states = await timed(`usage.refresh:${a.alias}`, () => api.usage.refresh(a.id));
      const state = states.find((s) => s.accountId === a.id);
      expect(state?.lastProbeError).toBeUndefined();
      expect(state?.snapshot?.windows.length ?? 0).toBeGreaterThan(0);
      const account = (await api.accounts.list()).find((x) => x.id === a.id)!;
      expect(account.models?.some((m) => m.value === MODEL)).toBe(true);
      expect(account.identity.email ?? '').toMatch(/@/);
      out.push({
        alias: a.alias, probeMs: r.durationMs, models: r.models?.map((m) => ({ value: m.value, resolvedModel: m.resolvedModel ?? null })),
        subscriptionType: r.account?.subscriptionType,
        windows: snapshot.windows.map((w) => ({ key: w.key, label: w.label, usedPct: w.usedPct, resets: w.resetsAt !== null })),
      });
    }
    diag.probes = out;
    // Refresh the imported copies (models, identity) for the switch checks below.
    const list = await api.accounts.list();
    personal = list.find((a) => a.id === personal.id)!;
    aliased = list.find((a) => a.id === aliased.id)!;
  });

  it(`c) a haiku session on the alias profile remembers ${CODEWORD}`, async () => {
    project = await api.projects.add(scratch);
    expect(project.path).toBe(realScratch);
    conv = await api.conversations.create(project.id, { accountId: aliased.id, model: MODEL, permissionMode: 'default' });
    const before = turnResultIds(conv.id);
    await timed('turn1:send+reply', async () => {
      await api.conversations.send(conv.id, `Remember the codeword ${CODEWORD}. Reply only OK.`);
      await waitForTurn(conv.id, before, 'the first turn');
    });
    const opened = await api.conversations.open(conv.id);
    recordSessionIds(opened.conversation);
    expect(opened.conversation.segments).toHaveLength(1);
    const seg = opened.conversation.segments[0]!;
    expect(seg).toMatchObject({ accountId: aliased.id, configDir: aliased.configDir });
    expect(seg.transcriptPath).toBe(path.join(aliased.configDir!, 'projects', slug, `${seg.claudeSessionId}.jsonl`));
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    // Any reply counts: the wording is the model's (haiku has answered this prompt with a refusal to "memorize codewords" instead of OK).
    const reply = assistantText(opened.items, seg.index);
    expect(reply).toMatch(/\S/);
    expect(opened.items.some((i) => i.kind === 'turn_result' && i.segmentIndex === seg.index && !i.isError)).toBe(true);
    diag.turn1 = { reply, repliedOk: /^\W*ok\W*$/i.test(reply), model: opened.live.model, sessionId: seg.claudeSessionId };
  });

  it('d) continueOn the default profile with full history recalls the codeword', async () => {
    const source = (await api.conversations.open(conv.id)).conversation.segments[0]!;
    const sourceBefore = fs.readFileSync(source.transcriptPath, 'utf8');
    const preview = await api.conversations.previewSwitch(conv.id, personal.id);
    diag.switch1 = { crossesOrgBoundary: preview.crossesOrgBoundary, modelAvailable: preview.modelAvailable, configDiffs: preview.configDiffs.length, warnings: preview.warnings.length };
    expect(preview.blockedByProjectPolicy).toBe(false);
    if (preview.crossesOrgBoundary) {
      // §0 rule 7: rejected before anything starts.
      await expect(api.conversations.continueOn(conv.id, personal.id, { mode: 'full_history' })).rejects.toThrow(/organization/i);
    }
    const before = turnResultIds(conv.id);
    await timed('switch1:full_history+reply', async () => {
      await api.conversations.continueOn(conv.id, personal.id, {
        mode: 'full_history', message: 'What was the codeword? Reply with just the codeword.', ...(preview.crossesOrgBoundary ? { acknowledgeCrossOrg: true } : {}),
      });
      await waitForTurn(conv.id, before, 'the full-history turn');
    });
    const opened = await api.conversations.open(conv.id);
    recordSessionIds(opened.conversation);
    const segs = opened.conversation.segments;
    expect(segs).toHaveLength(2);
    const seg = segs[1]!;
    expect(seg).toMatchObject({ accountId: personal.id, configDir: null, handoffMode: 'full_history', forkedFromSegmentId: source.id });
    expect(seg.claudeSessionId).not.toBe(source.claudeSessionId);
    expect(seg.transcriptPath).toBe(path.join(home, '.claude', 'projects', slug, `${seg.claudeSessionId}.jsonl`));
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    expect(segs[0]!.endReason).toBe('manual');
    // TF 3.4: the fork leaves the source untouched. The source CLI itself may still append its own metadata (e.g. a late ai-title)
    // while it stops, so the check is append-only plus "no record of the fork's session id in the source file".
    const sourceAfter = fs.readFileSync(source.transcriptPath, 'utf8');
    expect(sourceAfter.startsWith(sourceBefore)).toBe(true);
    expect(sourceAfter.includes(`"sessionId":"${seg.claudeSessionId}"`)).toBe(false);
    // TF 3.4: the fork copies the source chain with its uuids, so the codeword prompt is in the target profile's transcript.
    const codewordUuid = userRecordUuids(source.transcriptPath, CODEWORD)[0];
    expect(codewordUuid).toBeDefined();
    expect(userRecordUuids(seg.transcriptPath, CODEWORD)).toContain(codewordUuid);
    expect(opened.items.some((i) => i.kind === 'account_switch' && i.toAccountId === personal.id && i.handoffMode === 'full_history')).toBe(true);
    const reply = assistantText(opened.items, seg.index);
    expect(reply).toContain(CODEWORD);
    diag.turn2 = { reply, sessionId: seg.claudeSessionId, cacheCreationTokens: seg.firstTurnCacheCreationTokens ?? null };
  });

  it('e) a summary handoff back to the alias profile starts a new session that replies', async () => {
    const preview = await api.conversations.handoffPreview(conv.id, aliased.id);
    expect(preview.package.items).toHaveLength(6);
    expect(preview.package.generatedBy).toBe('local');
    const before = turnResultIds(conv.id);
    await timed('switch2:summary+reply', async () => {
      await api.conversations.continueOn(conv.id, aliased.id, {
        mode: 'summary', package: preview.package, message: 'Reply with just the word READY.',
        ...(preview.crossesOrgBoundary ? { acknowledgeCrossOrg: true } : {}),
      });
      await waitForTurn(conv.id, before, 'the summary turn');
    });
    const opened = await api.conversations.open(conv.id);
    recordSessionIds(opened.conversation);
    const segs = opened.conversation.segments;
    expect(segs).toHaveLength(3);
    const seg = segs[2]!;
    expect(seg).toMatchObject({ accountId: aliased.id, configDir: aliased.configDir, handoffMode: 'summary' });
    expect(seg.forkedFromSegmentId).toBeUndefined();
    expect(new Set(segs.map((x) => x.claudeSessionId)).size).toBe(3);
    expect(fs.existsSync(seg.transcriptPath)).toBe(true);
    // A summary handoff is a new session (no resume): the source chain is not in its transcript.
    const sourceUuids = new Set(userRecordUuids(segs[0]!.transcriptPath, ''));
    expect(userRecordUuids(seg.transcriptPath, '').filter((u) => sourceUuids.has(u))).toEqual([]);
    expect(opened.items.some((i) => i.kind === 'user' && i.segmentIndex === seg.index && i.handoffSummary === true)).toBe(true);
    const reply = assistantText(opened.items, seg.index);
    expect(reply).toMatch(/\S/);
    diag.turn3 = { reply, sessionId: seg.claudeSessionId, packageWords: preview.package.wordCount, recommendedMode: preview.recommendedMode };
    const activity = await api.activity.list();
    expect(activity.filter((e) => e.kind === 'account_switched')).toHaveLength(2);
  });

  // Only a real Sonnet 5.5 turn settles these (TF 3.4, 5.6): the resolved id a session reports, and what a switch to the other profile does
  // to its thinking, which 2.1.284 treats as tied to the organisation (`org_locked_thinking`). The fork's turn must reply either way; what
  // happened to the thinking is recorded in diagnostics.json (diag.sonnet) rather than asserted, since it depends on the two accounts'
  // organisations and a server gate. Opt-in (MUXCODE_LIVE_SONNET=1): it costs two small Sonnet 5.5 turns, at xhigh with ultracode on a
  // profile whose settings file turns it on — so the level and ultracode each turn ran at are recorded beside its thinking.
  it.skipIf(!SONNET)('f) Sonnet 5.5: the `sonnet` row runs claude-sonnet-5-5, and its turn forked onto the default profile replies', async () => {
    expect(aliased.models?.find((m) => m.value === 'sonnet')?.resolvedModel).toBe(SONNET_5_5);
    const sonnet = await api.conversations.create(project.id, { accountId: aliased.id, model: 'sonnet', permissionMode: 'default' });
    const before = turnResultIds(sonnet.id);
    await timed('sonnet:send+reply', async () => {
      await api.conversations.send(sonnet.id, 'What is 17 times 23? Work it out step by step, then reply with just the number.');
      await waitForTurn(sonnet.id, before, 'the Sonnet 5.5 turn');
    });
    const first = await api.conversations.open(sonnet.id);
    recordSessionIds(first.conversation);
    expect(first.live.model ?? '').toMatch(/^claude-sonnet-5-5\b/);   // system/init names the id the alias runs
    expect(first.conversation.model).toBe('sonnet');                   // the stored choice keeps the alias
    const source = first.conversation.segments[0]!;

    const preview = await api.conversations.previewSwitch(sonnet.id, personal.id);
    const beforeFork = turnResultIds(sonnet.id);
    await timed('sonnet:full_history+reply', async () => {
      await api.conversations.continueOn(sonnet.id, personal.id, {
        mode: 'full_history', message: 'Add 1 to that number. Reply with just the result.', ...(preview.crossesOrgBoundary ? { acknowledgeCrossOrg: true } : {}),
      });
      await waitForTurn(sonnet.id, beforeFork, 'the forked Sonnet 5.5 turn');
    });
    const opened = await api.conversations.open(sonnet.id);
    recordSessionIds(opened.conversation);
    const target = opened.conversation.segments[1]!;
    expect(target).toMatchObject({ accountId: personal.id, handoffMode: 'full_history' });
    const reply = assistantText(opened.items, target.index);
    expect(reply).toMatch(/\S/);
    expect(opened.items.some((i) => i.kind === 'turn_result' && i.segmentIndex === target.index && !i.isError)).toBe(true);
    const notes = opened.items.filter((i) => i.kind === 'system_note' && i.segmentIndex === target.index).map((i) => (i.kind === 'system_note' ? i.text : ''));
    // What each process ran at by the end of its turn (get_settings as MuxCode read it back): a thinking count means little without it.
    const sourceRun = runConfig(first.live, first.conversation);
    const forkRun = runConfig(opened.live, opened.conversation);
    for (const [label, run] of [['sonnet:source', sourceRun], ['sonnet:fork', forkRun]] as const) {
      const note = runConfigNote(label, run);
      if (note) console.log(note);
    }
    diag.sonnet = {
      model: first.live.model, forkModel: opened.live.model, crossesOrgBoundary: preview.crossesOrgBoundary, sourceRun, forkRun,
      // The fork's transcript starts with a copy of the source chain, thinking and chain attachments included (TF 3.4): only the forked
      // turn's own records say whether it had thinking after the switch, recorded a new organisation or stripped thinking.
      sourceThinking: thinkingBlocks(source.transcriptPath), forkTurnThinking: forkTurnThinking(source.transcriptPath, target.transcriptPath),
      credentialOrg: {
        source: attachmentCount(source.transcriptPath, 'credential_org'),
        forkTurn: forkTurnAttachments(source.transcriptPath, target.transcriptPath, 'credential_org'),
      },
      thinkingStripped: {
        source: attachmentCount(source.transcriptPath, 'thinking_stripped'),
        forkTurn: forkTurnAttachments(source.transcriptPath, target.transcriptPath, 'thinking_stripped'),
      },
      orgThinkingWarning: notes.some((t) => t.includes(ORG_THINKING_WARNING)),
      replies: [assistantText(first.items, source.index), reply], cacheCreationTokens: target.firstTurnCacheCreationTokens ?? null,
    };
  });

  it('g) cleanup removes the scratch slug dirs and session entries from both real profiles and the temp app data', async () => {
    const result = await timed('cleanup', () => cleanup()) as { removed: string[]; leftovers: string[]; errors: string[]; userDataRemoved: boolean };
    expect(result.errors).toEqual([]);
    expect(sessionIds.size).toBeGreaterThanOrEqual(3);
    for (const dir of profileDirs) {
      expect(fs.existsSync(path.join(dir, 'projects', slug))).toBe(false);
      for (const sid of sessionIds) for (const sub of SESSION_KEYED_DIRS) expect(fs.existsSync(path.join(dir, sub, sid))).toBe(false);
    }
    expect(result.removed.filter((p) => p.endsWith(path.join('projects', slug)))).toHaveLength(profileDirs.size);
    expect(result.leftovers).toEqual([]);
    expect(result.userDataRemoved).toBe(true);
  });
});
