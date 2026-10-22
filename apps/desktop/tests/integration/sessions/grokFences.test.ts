// Grok fences in SessionManager, TranscriptIndex and StaleSessions (ARCHITECTURE §2e, §5.8 "Grok fences"): without Grok sessions (no grok
// resolved: the harness's default), a Grok account or a Grok segment that exists — hand-made, or written by a later build — never reaches a
// path that runs `claude`, reads a Claude profile for it, or deletes in its home; a Grok account's configDir null (~/.grok) never stands
// for ~/.claude. Nothing here spawns grok or touches a real profile: the harness's temp HOME, the fake CLI, placeholder ids.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, DiscoveredSession, HandoffMode } from '@shared/models';
import { GROK_NO_TERMINAL, GROK_SESSIONS_UNAVAILABLE } from '@shared/providers';
import { GROK_SESSION_FILES_KEPT } from '../../../src/main/sessions/SessionManager';
import { StaleSessions } from '../../../src/main/sessions/StaleSessions';
import { writeLiveSession, writeTranscript } from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

const SID = '00000000-0000-7000-8000-000000000001';
const MODES: HandoffMode[] = ['full_history', 'summary', 'clean'];

let H: Harness;
let grok: Account;
let grokDefault: Account;

/** A Grok account the way grok-accounts.json gives it (§5.6): `provider: 'grok'`, configDir a GROK_HOME or null (~/.grok). */
function grokAccount(id: string, alias: string, configDir: string | null): Account {
  return {
    id, alias, color: '#4E9F72', configDir, origins: [{ kind: configDir === null ? 'default' : 'createdByApp' }], appOwned: configDir !== null,
    identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready', provider: 'grok',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false }, tierWeight: 1, addedAt: 0, monogram: 'GR',
  };
}

/** A Grok segment's files on disk (TF 10.4): `<home>/sessions/<encodeURIComponent(cwd)>/<id>/{summary.json, updates.jsonl}`. */
function grokSessionDir(sid = SID): string {
  return path.join(grok.configDir!, 'sessions', encodeURIComponent(H.repo), sid);
}

/**
 * Gives the default Claude profile (~/.claude) a CLAUDE.md the other profiles lack, so a Claude config diff against it is never empty: a
 * preview's `configDiffs: []` then proves the Grok guard, not two empty profiles. Only a CLAUDE.md, which the fake CLI never reads.
 */
function seedClaudeDefault(): void {
  fs.mkdirSync(path.join(H.home, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(H.home, '.claude', 'CLAUDE.md'), '# Harbor house rules\n');
}

/** A conversation whose latest segment is a Grok one (what a later build would have left), with its files on disk. */
function grokConversation(): string {
  const c = H.store.createConversation({ projectId: H.project.id, permissionMode: 'default', origin: 'app', initialAccountId: grok.id });
  fs.mkdirSync(grokSessionDir(), { recursive: true });
  const transcriptPath = path.join(grokSessionDir(), 'updates.jsonl');
  fs.writeFileSync(transcriptPath, '{}\n');
  fs.writeFileSync(path.join(grokSessionDir(), 'summary.json'), '{}\n');
  H.store.appendSegment(c.id, {
    provider: 'grok', accountId: grok.id, configDir: grok.configDir, claudeSessionId: SID, grokCwd: H.repo, transcriptPath, startedAt: 1,
  });
  return c.id;
}

beforeEach(async () => {
  H = await makeHarness();
  // Short: <GROK_HOME>/leader.sock must stay under 104 bytes (TF 10.2), and a temp HOME's real path is long already.
  grok = grokAccount('acc-grok', 'grok-team', path.join(H.home, '.gk'));
  grokDefault = grokAccount('acc-grok-default', 'grok', null);
  H.accounts.push(grok, grokDefault);
});

afterEach(async () => {
  const pids = H.log().map((l) => l.pid);
  await H.cleanup();
  expect(pids.filter(alive)).toEqual([]);
});

describe('a Grok account or segment never runs `claude`', () => {
  it('create on a Grok account is refused, and nothing is stored', async () => {
    const before = H.store.listConversations(H.project.id).length;
    for (const a of [grok, grokDefault]) {
      await expect(H.sm.create(H.project.id, { accountId: a.id })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    }
    expect(H.store.listConversations(H.project.id)).toHaveLength(before);
  });

  it('a session on a Grok segment: send, /clear, a handoff, a regenerate, the terminal command and a terminal release are refused', async () => {
    const id = grokConversation();
    await expect(H.sm.send(id, 'hello')).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    await expect(H.sm.clearContext(id)).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    for (const mode of MODES) {
      expect(() => H.sm.assertCanContinueOn(id, H.personal.id, { mode, acknowledgeCrossOrg: true })).toThrow(GROK_SESSIONS_UNAVAILABLE);
      await expect(H.sm.continueOn(id, H.personal.id, { mode, acknowledgeCrossOrg: true })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    }
    await expect(H.sm.regenerateHandoffSummary(id, H.personal.id, { acknowledgeCrossOrg: true })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    expect(() => H.sm.terminalCommand(id)).toThrow(GROK_NO_TERMINAL);
    await expect(H.sm.releaseForTerminal(id)).rejects.toThrow(GROK_NO_TERMINAL);
    // The preview still opens, but never diffs a Claude profile in place of the Grok home (a diff of the empty `.gk` against the
    // seeded ~/.claude would say "CLAUDE.md: absent → present").
    seedClaudeDefault();
    expect((await H.sm.previewSwitch(id, H.personal.id)).configDiffs).toEqual([]);
    expect(H.log()).toEqual([]);
    expect(H.store.getConversation(id)!.segments).toHaveLength(1);
  });

  it('a session created on a Claude account but stored on a Grok one (a later build) is refused at send, before anything spawns', async () => {
    const c = H.store.createConversation({ projectId: H.project.id, permissionMode: 'default', origin: 'app', initialAccountId: grok.id });
    await expect(H.sm.send(c.id, 'hello')).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
    expect(() => H.sm.terminalCommand(c.id)).toThrow(GROK_NO_TERMINAL);
    expect(H.log()).toEqual([]);
    expect(H.store.getConversation(c.id)!.segments).toEqual([]);
  });

  it('a running Claude session: a handoff to a Grok account is refused in every mode before the source stops, and the session goes on', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'remember the lighthouse');
    const pid = H.log()[0]!.pid;
    seedClaudeDefault();
    // The seed takes: a Claude target's preview names it. A Grok target's never does (the Grok home is no Claude profile).
    expect((await H.sm.previewSwitch(conv.id, H.work.id)).configDiffs).toContain('CLAUDE.md: present → absent');
    for (const target of [grok, grokDefault]) {
      for (const mode of MODES) {
        await expect(H.sm.continueOn(conv.id, target.id, { mode, acknowledgeCrossOrg: true })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
      }
      await expect(H.sm.regenerateHandoffSummary(conv.id, target.id, { acknowledgeCrossOrg: true })).rejects.toThrow(GROK_SESSIONS_UNAVAILABLE);
      expect((await H.sm.previewSwitch(conv.id, target.id)).configDiffs).toEqual([]);
    }
    expect(alive(pid)).toBe(true);
    expect(H.state(conv.id)).toMatchObject({ phase: 'idle', accountId: H.personal.id });
    expect(H.store.getConversation(conv.id)!.segments).toHaveLength(1);
    await H.sendAndWait(conv.id, 'still there?');
    expect(H.log().map((l) => l.pid)).toEqual([pid]);   // the same process answered: nothing was stopped or spawned
  });
});

describe("a Grok account's configDir null is ~/.grok, never ~/.claude", () => {
  beforeEach(() => {
    // Only a Grok account has configDir null: no Claude account claims the default profile.
    H.accounts.splice(H.accounts.indexOf(H.personal), 1);
  });

  it('TranscriptIndex: no profile root, no discovered session and no live holder in ~/.claude', async () => {
    const claudeDir = path.join(H.home, '.claude');
    const t = writeTranscript(claudeDir, { cwd: H.repo, turns: [{ user: 'Plan the berth screen' }] });
    writeLiveSession(claudeDir, { sessionId: t.sessionId, cwd: H.repo });
    expect(H.index.profileRoots().map((p) => p.accountId)).toEqual([H.work.id]);
    expect(H.index.profileRoots().some((p) => p.dir === claudeDir)).toBe(false);
    expect(await H.index.scanProject(H.repo)).toEqual([]);
    expect(await H.index.findLiveHolders(t.sessionId)).toEqual([]);
    // With the Claude default account back, the same transcript and holder are found, on that account.
    H.accounts.unshift(H.personal);
    expect((await H.index.scanProject(H.repo)).map((s) => [s.sessionId, s.accountId])).toEqual([[t.sessionId, H.personal.id]]);
    expect((await H.index.findLiveHolders(t.sessionId)).map((x) => x.pid)).toEqual([process.pid]);
  });

  it('StaleSessions: offers nothing in ~/.claude and names no Grok account', async () => {
    writeTranscript(path.join(H.home, '.claude'), { cwd: '/Users/alex/Projects/atlas', turns: [{ user: 'Why does the deploy hang?' }] });
    const stale = new StaleSessions({ home: H.home, accounts: () => H.accounts, store: H.store, index: H.index, now: () => 1_700_000_000_000 });
    const scan = await stale.scan();
    expect(scan.sessions.filter((s) => s.configDir === null)).toEqual([]);
    expect(scan.sessions.map((s) => s.accountAlias)).not.toContain(grokDefault.alias);
  });

  it('StaleSessions: a ~/.claude row is named for the Claude default account, even with a Grok `null` account listed first', async () => {
    // Both `null` accounts, the Grok one ahead: only StaleSessions' own Claude filter keeps the row off the Grok alias.
    H.accounts.splice(H.accounts.indexOf(grokDefault), 1);
    H.accounts.unshift(grokDefault, H.personal);
    const t = writeTranscript(path.join(H.home, '.claude'), { cwd: '/Users/alex/Projects/atlas', turns: [{ user: 'Why does the deploy hang?' }] });
    const stale = new StaleSessions({ home: H.home, accounts: () => H.accounts, store: H.store, index: H.index, now: () => 1_700_000_000_000 });
    const scan = await stale.scan();
    expect(scan.sessions.filter((s) => s.configDir === null).map((s) => [s.sessionId, s.accountAlias])).toEqual([[t.sessionId, H.personal.alias]]);
  });

  it('importDiscovered never attaches a Claude transcript to a Grok account', async () => {
    const t = writeTranscript(path.join(H.home, '.claude'), { cwd: H.repo, turns: [{ user: 'Plan the berth screen' }] });
    const found: DiscoveredSession = {
      configDir: null, accountId: 'acc-gone', sessionId: t.sessionId, transcriptPath: t.path, cwd: H.repo, title: 'Plan the berth screen',
      lastModified: 1, sizeBytes: fs.statSync(t.path).size,
    };
    vi.spyOn(H.index, 'scanProject').mockResolvedValue([found]);
    await expect(H.sm.importDiscovered(H.project.id, found)).rejects.toThrow(/not connected to MuxCode/);
    expect(H.store.findBySessionId(t.sessionId)).toBeUndefined();
  });

  it('removal: a ~/.claude transcript is outside every profile MuxCode manages; a Grok session dir is kept; nothing is deleted', async () => {
    const claudeDir = path.join(H.home, '.claude');
    const t = writeTranscript(claudeDir, { cwd: H.repo, turns: [{ user: 'Plan the berth screen' }] });
    const id = grokConversation();
    // A segment of a CONNECTED Claude account whose recorded transcript sits in ~/.claude: only an account's own profile can claim it,
    // and the one `null` account is Grok's. (A removed account's segment is planned in its recorded dir instead — the next test.)
    H.store.appendSegment(id, { accountId: H.work.id, configDir: null, claudeSessionId: t.sessionId, transcriptPath: t.path, startedAt: 2 });
    const preview = await H.sm.previewRemove(id);
    expect(preview.transcripts).toEqual([]);
    expect(preview.fileHistory).toEqual([]);
    expect(preview.otherPaths).toEqual([]);
    expect(preview.blocked).toEqual([
      { what: grokSessionDir(), kind: 'transcript', reason: GROK_SESSION_FILES_KEPT },
      { what: t.path, kind: 'transcript', reason: 'Outside every profile MuxCode manages, so MuxCode does not delete it.' },
    ]);
    const result = await H.sm.remove(id, { transcripts: true });
    expect(result).toMatchObject({ removed: true, deleted: [] });
    expect(fs.existsSync(t.path)).toBe(true);
    expect(fs.existsSync(path.join(grokSessionDir(), 'updates.jsonl'))).toBe(true);
    expect(fs.existsSync(path.join(grokSessionDir(), 'summary.json'))).toBe(true);
  });

  it('removal: a removed Grok account\'s segment never makes ~/.claude a recorded profile; a removed Claude account\'s segment does', async () => {
    const claudeDir = path.join(H.home, '.claude');
    const t = writeTranscript(claudeDir, { cwd: H.repo, turns: [{ user: 'Plan the berth screen' }] });
    H.accounts.splice(H.accounts.indexOf(grokDefault), 1);   // accounts.forget on the Grok default: no account has configDir null now
    const c = H.store.createConversation({ projectId: H.project.id, permissionMode: 'default', origin: 'app', initialAccountId: grok.id });
    const grokDir = path.join(H.home, '.grok', 'sessions', encodeURIComponent(H.repo), SID);   // ~/.grok: that account's configDir null
    H.store.appendSegment(c.id, {
      provider: 'grok', accountId: grokDefault.id, configDir: null, claudeSessionId: SID, grokCwd: H.repo,
      transcriptPath: path.join(grokDir, 'updates.jsonl'), startedAt: 1,
    });
    H.store.appendSegment(c.id, { accountId: H.work.id, configDir: null, claudeSessionId: t.sessionId, transcriptPath: t.path, startedAt: 2 });
    const preview = await H.sm.previewRemove(c.id);
    expect(preview.transcripts).toEqual([]);
    expect(preview.blocked).toEqual([
      { what: grokDir, kind: 'transcript', reason: GROK_SESSION_FILES_KEPT },
      { what: t.path, kind: 'transcript', reason: 'Outside every profile MuxCode manages, so MuxCode does not delete it.' },
    ]);
    // A transcript there on a segment of the removed Claude default account is MuxCode's own copy, in the dir it recorded (§5.8).
    const t2 = writeTranscript(claudeDir, { cwd: H.repo, turns: [{ user: 'Draft the tide table' }] });
    const own = H.store.createConversation({ projectId: H.project.id, permissionMode: 'default', origin: 'app', initialAccountId: H.work.id });
    H.store.appendSegment(own.id, { accountId: H.personal.id, configDir: null, claudeSessionId: t2.sessionId, transcriptPath: t2.path, startedAt: 3 });
    const ownPreview = await H.sm.previewRemove(own.id);
    expect(ownPreview.transcripts.map((x) => [x.path, x.accountAlias])).toEqual([[t2.path, 'a removed account']]);
  });
});
