// Handoffs across providers and /clear on Grok (ARCHITECTURE §5.16 "Across providers", §5.8d; grok design §8, §11 P8, D17, D19, D20, R6;
// TF 10.4), against fake-claude and fake-grok: Claude → Grok and Grok → Claude take a summary or a clean start and never the whole history
// (refused before the source stops), the summary is the target's first prompt and is built from every segment's items (a Grok Write/Edit
// card's files included), no model crosses and the Claude one survives the Grok hop, the provider acknowledgement is mandatory, and a Grok
// /clear opens a new Grok session and closes the old one without touching its folder. Each test reads what the two CLIs were sent
// (FAKE_GROK_WIRE_LOG, the fake-claude invocation log and transcripts) and what SessionManager emitted. Temp HOMEs only, placeholder ids.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { Account, LiveSessionState } from '@shared/models';
import {
  crossProviderModelLine, grokSlashRefusal, handoffModeUnavailableReason, regenerateUnavailableReason,
} from '@shared/providers';
import { switchEffort } from '@shared/effort';
import { UUID_V7_RE } from '../../../src/main/grok/ids';
import {
  addGrokHome, FAKE_GROK_BIN, readGrokLog, readGrokWire, readJsonl, setGrokLoggedOut, setGrokScenario, type FakeGrokScenario, type GrokLogLine,
} from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

let H: Harness;
let grok: Account;
let grokHome: string;
let log: string;
let wire: string;

/** A Grok account the way grok-accounts.json gives it (§5.6): the default home, signed in, the 1.0.62 lineup its probe listed. */
function grokAccount(id: string, alias: string): Account {
  return {
    id, alias, color: '#4E9F72', configDir: null, origins: [{ kind: 'default' }], appOwned: false, identity: { email: 'alex@example.com' },
    kind: 'personal', status: 'ready', provider: 'grok', tierWeight: 1, addedAt: 0, monogram: 'GR',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
    models: [
      { value: 'grok-4.7', displayName: 'Grok 4.7', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
      { value: 'grok-4.5', displayName: 'Grok 4.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] },
    ],
  };
}

beforeEach(async () => {
  H = await makeHarness();
  grokHome = addGrokHome(H.home, null).dir;
  grok = grokAccount('acc-grok', 'grok');
  H.accounts.push(grok);
  H.grokBinary = { path: FAKE_GROK_BIN, version: '1.0.62', source: 'env' };
  log = H.h.path('grok.log');
  wire = H.h.path('grok-wire.log');
  Object.assign(H.extraEnv, { FAKE_GROK_LOG: log, FAKE_GROK_WIRE_LOG: wire, FAKE_GROK_EOF_EXIT_MS: '50' });
});

afterEach(async () => {
  const pids = [...H.log().map((l) => l.pid), ...grokStarts().map((l) => l.pid)];
  await H.cleanup();
  expect(pids.filter(alive)).toEqual([]);
});

const grokStarts = (): GrokLogLine[] => readGrokLog(log).filter((l) => l.event === 'start' && l.argv?.[0] === 'agent');
const sent = (): any[] => readGrokWire(wire);
const requests = (method: string): any[] => sent().filter((m) => m.method === method);
const prompts = (): string[][] => requests('session/prompt').map((m) => m.params.prompt.map((b: { text: string }) => b.text));
const scenario = (s: FakeGrokScenario | null) => setGrokScenario(grokHome, s);
const ofKind = <K extends ChatItem['kind']>(id: string, kind: K) => H.items(id).filter((i): i is Extract<ChatItem, { kind: K }> => i.kind === kind);
const state = (id: string) => H.state(id)!;
const settled = (s: LiveSessionState | undefined) => !!s && (s.phase === 'idle' || s.phase === 'limited' || s.phase === 'error');
const argAfter = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const segments = (id: string) => H.store.getConversation(id)!.segments;

/** A Claude session on the personal account with one turn behind it (its process runs on). */
async function claudeSession(o: { model?: string } = {}): Promise<string> {
  const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, ...o });
  await H.sendAndWait(conv.id, 'Remember the codeword PAPAYA-42');
  return conv.id;
}

/** A Grok session with one turn behind it (its engine runs on). */
async function grokSession(text = 'hello grok'): Promise<string> {
  const conv = await H.sm.create(H.project.id, { accountId: grok.id });
  await H.sm.send(conv.id, text);
  await H.waitFor(() => ofKind(conv.id, 'turn_result').length >= 1 && settled(H.state(conv.id)), 'the first Grok turn');
  return conv.id;
}

/** Sends with a fake-grok tool scenario and allows its card; resolves once the turn has ended. */
async function allowedTool(id: string, s: FakeGrokScenario, text: string): Promise<void> {
  const before = ofKind(id, 'turn_result').length;
  scenario(s);
  await H.sm.send(id, text);
  const card = await H.waitFor(() => H.state(id)?.pendingPermissions[0], `the ${s} card`);
  await H.sm.respondPermission(id, card.requestId, { behavior: 'allow' });
  await H.waitFor(() => ofKind(id, 'turn_result').length > before && settled(H.state(id)), `the ${s} turn`);
  scenario(null);
}

describe('Claude → Grok', () => {
  it('full history is refused before the source stops, with the reason its card shows; the Claude process goes on', async () => {
    const id = await claudeSession();
    const pid = H.log()[0]!.pid;
    const reason = handoffModeUnavailableReason('full_history', 'claude', 'grok', grok.alias)!;
    expect(reason).toBe("grok is a Grok account and can't read a Claude conversation. Continue with a summary or start clean.");
    expect(() => H.sm.assertCanContinueOn(id, grok.id, { mode: 'full_history', acknowledgeCrossOrg: true })).toThrow(reason);
    await expect(H.sm.continueOn(id, grok.id, { mode: 'full_history', acknowledgeCrossOrg: true })).rejects.toThrow(reason);
    expect(alive(pid)).toBe(true);
    expect(grokStarts()).toEqual([]);
    expect(state(id)).toMatchObject({ phase: 'idle', accountId: H.personal.id });
    expect(segments(id)).toHaveLength(1);
    await H.sendAndWait(id, 'still there?');
    expect(H.log().map((l) => l.pid)).toEqual([pid]);   // the same process answered: nothing was stopped or spawned
  });

  it('the preview: full history and regenerate unavailable with their reasons, summary recommended, no Claude diff, no model crossing', async () => {
    const id = await claudeSession({ model: 'opus' });
    const p = await H.sm.handoffPreview(id, grok.id);
    expect(p).toMatchObject({
      fromAccountId: H.personal.id, toAccountId: grok.id, crossesOrgBoundary: true, crossesProvider: true, modelAvailable: false,
      configDiffs: [], mcpBefore: [], mcpAfter: [], recommendedMode: 'summary',
      unavailableModes: { full_history: handoffModeUnavailableReason('full_history', 'claude', 'grok', grok.alias) },
      regenerateUnavailable: regenerateUnavailableReason('grok', grok.alias),
    });
    expect(p).not.toHaveProperty('effort');   // no Claude level is clamped onto Grok
    expect(p.warnings).toContain(crossProviderModelLine('grok', grok.alias));
    expect(p.warnings).toContain("This conversation's history is sent to xAI");
    // A Claude → Claude preview of the same session carries none of it.
    const same = await H.sm.handoffPreview(id, H.work.id);
    for (const key of ['unavailableModes', 'regenerateUnavailable', 'crossesProvider'] as const) expect(same).not.toHaveProperty(key);
    // The regenerate turn runs `claude` on the target: never on a Grok account, and nothing is spawned for it.
    await expect(H.sm.regenerateHandoffSummary(id, grok.id, { acknowledgeCrossOrg: true })).rejects.toThrow(regenerateUnavailableReason('grok', grok.alias)!);
    expect(grokStarts()).toEqual([]);
    expect(H.log()).toHaveLength(1);
  });

  it('summary: the Claude source stops, a new Grok session opens with our UUIDv7 in the exact cwd, and its first prompt is the summary', async () => {
    const id = await claudeSession({ model: 'opus' });
    const pid = H.log()[0]!.pid;
    const source = segments(id)[0]!;
    const preview = await H.sm.handoffPreview(id, grok.id);
    const pkg = { ...preview.package, sections: { ...preview.package.sections, next: 'Keep the header work going.' } };
    await H.sm.continueOn(id, grok.id, { mode: 'summary', acknowledgeCrossOrg: true, package: pkg, message: 'Carry on with the header.' });
    await H.waitFor(() => ofKind(id, 'turn_result').length === 2 && settled(H.state(id)), 'the summary turn on Grok');

    expect(alive(pid)).toBe(false);
    expect(H.log()).toHaveLength(1);   // no claude ran for the target
    expect(grokStarts()).toHaveLength(1);
    expect(grokStarts()[0]).toMatchObject({ cwd: H.repo, leakedKeys: [], compatOff: true });
    const open = requests('session/new')[0]!.params;
    expect(open).toEqual({ cwd: H.repo, mcpServers: [], _meta: { sessionId: expect.stringMatching(UUID_V7_RE), yoloMode: false, autoMode: false } });
    const [seg0, seg1] = segments(id);
    expect(seg0).toMatchObject({ id: source.id, endReason: 'manual' });
    expect(seg1).toMatchObject({
      index: 1, provider: 'grok', accountId: grok.id, configDir: null, claudeSessionId: open._meta.sessionId, grokCwd: H.repo, handoffMode: 'summary',
      transcriptPath: path.join(grokHome, 'sessions', encodeURIComponent(H.repo), open._meta.sessionId, 'updates.jsonl'),
    });
    expect(seg1).not.toHaveProperty('forkedFromSegmentId');
    // The first prompt grok received is exactly the rendered summary, flagged on the item MuxCode shows.
    const summaryItem = ofKind(id, 'user').find((u) => u.handoffSummary)!;
    expect(summaryItem.segmentIndex).toBe(1);
    expect(summaryItem.text.startsWith('Continuing a session from another account. Handoff summary:\n\nPROJECT\nharbor')).toBe(true);
    expect(summaryItem.text).toContain('\n\nNEXT\nKeep the header work going.');
    expect(summaryItem.text.endsWith('\n\nCarry on with the header.')).toBe(true);
    expect(prompts()).toEqual([[summaryItem.text]]);
    // The divider, the activity, the live state and the lock follow the target.
    expect(ofKind(id, 'account_switch')).toEqual([expect.objectContaining({ fromAccountId: H.personal.id, toAccountId: grok.id, handoffMode: 'summary', segmentIndex: 1 })]);
    expect(H.activity.list().map((e) => e.kind)).toEqual(expect.arrayContaining(['account_switched', 'handoff_summarised']));
    // The window the Grok target said as it opened stays (it says it once per start), never the Claude source's.
    expect(state(id)).toMatchObject({ phase: 'idle', provider: 'grok', accountId: grok.id, model: 'grok-4.7', contextWindow: 256_000 });
    expect(H.sm.lock.holder(seg1!.claudeSessionId)).toBe(`chat:${id}`);
    expect(H.sm.lock.holder(source.claudeSessionId)).toBeUndefined();
    // No model crossed (D20): the Claude choice stays the conversation's, and nothing was written for Grok.
    expect(H.store.getConversation(id)).toMatchObject({ model: 'opus' });
    expect(H.store.getConversation(id)!.agentSettings).toBeUndefined();

    // A restart reads both segments back, each with its own reader: the summary card once, after the divider.
    await H.restart();
    const opened = await H.sm.open(id);
    const at = opened.items.findIndex((i) => i.kind === 'account_switch');
    expect(opened.items[at]).toMatchObject({ toAccountId: grok.id, handoffMode: 'summary' });
    expect(opened.items.slice(at + 1)[0]).toMatchObject({ kind: 'user', handoffSummary: true, segmentIndex: 1 });
    expect(opened.items.filter((i) => i.kind === 'user' && (i as { handoffSummary?: boolean }).handoffSummary)).toHaveLength(1);
  });

  it('clean: the Grok session opens and is sent nothing without a message; with one, that message alone', async () => {
    const id = await claudeSession();
    await H.sm.continueOn(id, grok.id, { mode: 'clean', acknowledgeCrossOrg: true });
    await H.waitFor(() => settled(H.state(id)) && H.state(id)!.provider === 'grok', 'the Grok target');
    expect(requests('session/new')).toHaveLength(1);
    expect(prompts()).toEqual([]);
    expect(segments(id)[1]).toMatchObject({ provider: 'grok', handoffMode: 'clean' });
    expect(H.items(id).filter((i) => i.segmentIndex === 1 && i.kind === 'user')).toEqual([]);
    await H.sm.send(id, 'Fix the header overlap');
    await H.waitFor(() => ofKind(id, 'turn_result').length === 2 && settled(H.state(id)), 'the first Grok turn');
    expect(prompts()).toEqual([['Fix the header overlap']]);
    expect(JSON.stringify(prompts())).not.toContain('PAPAYA-42');

    const other = await claudeSession();
    await H.sm.stop(id);
    await H.sm.continueOn(other, grok.id, { mode: 'clean', acknowledgeCrossOrg: true, message: 'Start on the footer.' });
    await H.waitFor(() => prompts().length === 2 && settled(H.state(other)), 'the clean message on Grok');
    expect(prompts()[1]).toEqual(['Start on the footer.']);
    expect(ofKind(other, 'user').filter((u) => u.segmentIndex === 1).map((u) => [u.text, u.handoffSummary])).toEqual([['Start on the footer.', undefined]]);
  });

  it('a refused command or an unreadable image as the first message is refused before the source stops', async () => {
    const id = await claudeSession();
    const pid = H.log()[0]!.pid;
    await expect(H.sm.continueOn(id, grok.id, { mode: 'clean', acknowledgeCrossOrg: true, message: '/always-approve' })).rejects.toThrow(grokSlashRefusal('/always-approve')!);
    await expect(H.sm.continueOn(id, grok.id, { mode: 'summary', acknowledgeCrossOrg: true, message: 'look\n\n@/Users/alex/shot.png' })).rejects.toThrow(/Couldn't attach shot\.png/);
    expect(alive(pid)).toBe(true);
    expect(grokStarts()).toEqual([]);
  });

  it('no grok to start, or a signed-out Grok home, is refused before the source stops; the Claude process goes on', async () => {
    const id = await claudeSession();
    const pid = H.log()[0]!.pid;
    // Grok sessions on, but no grok found (or a custom path gone): the resolve's warning, before anything stops.
    const found = H.grokBinary!;
    H.grokBinary = { path: '', version: null, source: 'system', warning: 'No grok-native was found' };
    expect(() => H.sm.assertCanContinueOn(id, grok.id, { mode: 'clean', acknowledgeCrossOrg: true })).toThrow('No grok-native was found');
    await expect(H.sm.continueOn(id, grok.id, { mode: 'clean', acknowledgeCrossOrg: true })).rejects.toThrow('No grok-native was found');
    H.grokBinary = found;
    // A home with no auth.json (a stat only, TF 10.3): its saved status still says ready, so assertCanContinueOn alone lets it through.
    fs.rmSync(path.join(grokHome, 'auth.json'));
    expect(() => H.sm.assertCanContinueOn(id, grok.id, { mode: 'summary', acknowledgeCrossOrg: true })).not.toThrow();
    await expect(H.sm.assertTargetSignedIn(grok.id)).rejects.toThrow('grok needs to sign in again');
    await expect(H.sm.assertTargetSignedIn(H.work.id)).resolves.toBeUndefined();   // a Claude target is judged by its status
    await expect(H.sm.continueOn(id, grok.id, { mode: 'summary', acknowledgeCrossOrg: true })).rejects.toThrow('grok needs to sign in again');
    expect(alive(pid)).toBe(true);
    expect(grokStarts()).toEqual([]);
    expect(state(id)).toMatchObject({ phase: 'idle', accountId: H.personal.id, pid });
    expect(segments(id)).toHaveLength(1);
    await H.sendAndWait(id, 'still there?');
    expect(H.log().map((l) => l.pid)).toEqual([pid]);
  });

  it('a Grok target that fails to start leaves the Claude session as it was — account, model, segment — and the next send resumes Claude', async () => {
    const id = await claudeSession();
    const source = segments(id)[0]!;
    // A Grok pick stored for this conversation (an earlier Grok hop): what a Grok start would open on, and never Claude's (D20).
    H.store.updateConversation(id, { agentSettings: { grok: { model: 'grok-4.5' } } });
    const before = await H.waitFor(() => H.state(id)?.contextWindow !== undefined && H.state(id), 'the Claude window');   // read after the turn
    expect(before.model).toBeTruthy();
    expect(before.model).not.toBe('grok-4.5');
    // auth.json is there, so the pre-check passes; grok itself says the home is signed out as the session opens.
    setGrokLoggedOut(grokHome, true);
    await expect(H.sm.continueOn(id, grok.id, { mode: 'summary', acknowledgeCrossOrg: true })).rejects.toThrow('grok needs to sign in again');
    expect(grokStarts()).toHaveLength(1);
    // What was emitted with the failure: the Claude session, on its Claude account, with its model, effort and window — no Grok tag.
    const after = state(id);
    expect(after).not.toHaveProperty('provider');
    expect(after).toMatchObject({ phase: 'closed', accountId: H.personal.id, model: before.model, lastError: 'grok needs to sign in again' });
    expect(after.effort).toEqual(before.effort);
    expect(after.contextWindow).toBe(before.contextWindow);
    expect(segments(id)).toEqual([expect.objectContaining({ id: source.id, accountId: H.personal.id })]);
    expect(segments(id)[0]).not.toHaveProperty('endedAt');
    expect(H.sm.lock.holder(source.claudeSessionId)).toBeUndefined();
    // The next send resumes the Claude segment with the Claude model, never the Grok one.
    await H.sendAndWait(id, 'carry on here');
    const resumed = H.log()[1]!;
    expect(argAfter(resumed.argv, '--resume')).toBeTruthy();
    expect(resumed.argv.join(' ')).toContain(source.claudeSessionId);
    expect(argAfter(resumed.argv, '--model')).toBe(before.model);
    expect(state(id)).not.toHaveProperty('provider');
    expect(state(id)).toMatchObject({ phase: 'idle', accountId: H.personal.id });
    expect(segments(id)).toHaveLength(1);
  });
});

describe('Grok → Claude', () => {
  it('summary from Grok items: the files Grok wrote and edited reach fake-claude\'s first user record; the Grok engine closes', async () => {
    const id = await grokSession('start the probe');
    await allowedTool(id, 'write', 'write the probe');
    await allowedTool(id, 'edit', 'edit the app');
    const grokSid = segments(id)[0]!.claudeSessionId;
    const enginePid = state(id).pid!;
    expect(ofKind(id, 'tool_use').map((t) => t.name)).toEqual(['Write', 'Edit']);

    const preview = await H.sm.handoffPreview(id, H.personal.id);
    expect(preview).toMatchObject({
      crossesProvider: true, crossesOrgBoundary: true, modelAvailable: false, configDiffs: [], mcpBefore: [], mcpAfter: [], recommendedMode: 'summary',
      unavailableModes: { full_history: "claude is a Claude account and can't read a Grok conversation. Continue with a summary or start clean." },
    });
    expect(preview).not.toHaveProperty('regenerateUnavailable');   // a Claude target hosts the regenerate turn
    expect(preview.package.items.find((i) => i.key === 'files')).toMatchObject({ detail: '2 files' });
    expect(preview.package.sections.project).toContain('Files: src/app.ts, probe.txt');
    await expect(H.sm.continueOn(id, H.personal.id, { mode: 'full_history', acknowledgeCrossOrg: true })).rejects.toThrow(/can't read a Grok conversation/);
    expect(alive(enginePid)).toBe(true);

    await H.sm.continueOn(id, H.personal.id, { mode: 'summary', acknowledgeCrossOrg: true });
    await H.waitFor(() => ofKind(id, 'turn_result').length === 4 && settled(H.state(id)), 'the summary turn on Claude');
    expect(alive(enginePid)).toBe(false);
    expect(requests('session/close').map((m) => m.params.sessionId)).toEqual([grokSid]);   // the stop's own sequence (D21)
    expect(H.sm.lock.holder(grokSid)).toBeUndefined();
    const seg1 = segments(id)[1]!;
    expect(seg1).toMatchObject({ accountId: H.personal.id, configDir: null, handoffMode: 'summary' });
    expect(seg1).not.toHaveProperty('provider');
    expect(segments(id)[0]).toMatchObject({ provider: 'grok', endReason: 'manual' });
    const line = H.log()[0]!;
    expect(line.argv).not.toContain('--resume');
    expect(argAfter(line.argv, '--session-id')).toBe(seg1.claudeSessionId);
    expect(line.leakedKeys).toEqual([]);
    const firstUser = readJsonl(seg1.transcriptPath).find((r) => r.type === 'user');
    expect(firstUser.message.content).toContain('Files: src/app.ts, probe.txt');
    expect(firstUser.message.content).toBe(ofKind(id, 'user').find((u) => u.handoffSummary)!.text);
    expect(state(id)).not.toHaveProperty('provider');
    expect(state(id)).toMatchObject({ accountId: H.personal.id, phase: 'idle' });
  });

  it('clean without a message sends Claude nothing; the Claude model chosen before the Grok hop is the one Claude runs again', async () => {
    const id = await claudeSession({ model: 'opus' });
    expect(argAfter(H.log()[0]!.argv, '--model')).toBe('opus');
    // A project's Claude settings name a mode Grok applies whatever MuxCode sends (R1): the Grok engine's state says so.
    fs.mkdirSync(path.join(H.repo, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(H.repo, '.claude', 'settings.local.json'), `${JSON.stringify({ permissions: { defaultMode: 'acceptEdits' } })}\n`);
    await H.sm.continueOn(id, grok.id, { mode: 'summary', acknowledgeCrossOrg: true });
    await H.waitFor(() => ofKind(id, 'turn_result').length === 2 && settled(H.state(id)), 'the Grok turn');
    expect(state(id).inheritedPermissionMode).toMatchObject({ mode: 'acceptEdits' });
    await H.sm.setModel(id, 'grok-4.5');   // a Grok pick is Grok's alone (D20)
    expect(H.store.getConversation(id)).toMatchObject({ model: 'opus', agentSettings: { grok: { model: 'grok-4.5' } } });

    await H.sm.continueOn(id, H.personal.id, { mode: 'clean', acknowledgeCrossOrg: true });
    await H.waitFor(() => settled(H.state(id)) && H.state(id)!.accountId === H.personal.id && H.log().length === 2, 'the Claude target');
    const back = H.log()[1]!;
    expect(argAfter(back.argv, '--model')).toBe('opus');
    expect(back.argv).not.toContain('--resume');
    const seg2 = segments(id)[2]!;
    expect(seg2).toMatchObject({ handoffMode: 'clean', accountId: H.personal.id });
    expect(fs.existsSync(seg2.transcriptPath)).toBe(false);   // nothing was sent, so the CLI wrote nothing
    expect(H.items(id).filter((i) => i.segmentIndex === 2 && i.kind === 'user')).toEqual([]);
    expect(state(id)).toMatchObject({ model: 'opus' });
    expect(state(id)).not.toHaveProperty('inheritedPermissionMode');   // Grok only: never on a Claude session's state (§2)
    expect(H.store.getConversation(id)).toMatchObject({ model: 'opus', agentSettings: { grok: { model: 'grok-4.5' } } });
  });

  it('the preview says what a Claude target that lacks the Claude model runs — its default, the effort clamped to it — as continueOn starts it', async () => {
    const id = await claudeSession({ model: 'opus' });
    await H.sm.continueOn(id, grok.id, { mode: 'summary', acknowledgeCrossOrg: true });
    await H.waitFor(() => ofKind(id, 'turn_result').length === 2 && settled(H.state(id)), 'the Grok turn');
    H.store.updateConversation(id, { effort: 'max' });
    // claude-work lists no Opus, and its default takes no level above high.
    H.work.models = [
      { value: 'default', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
      { value: 'sonnet', displayName: 'Sonnet', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
    ];
    const p = await H.sm.handoffPreview(id, H.work.id);
    const effort = switchEffort('max', H.work, undefined);
    expect(effort.effort).toEqual({ requested: 'max', target: 'high', lowered: true });
    expect(p).toMatchObject({ crossesProvider: true, modelAvailable: false, effort: effort.effort });
    expect(p.warnings).toContain(crossProviderModelLine('claude', H.work.alias));   // "… runs Claude's default model there"
    expect(p.warnings).toContain(effort.warning);
    expect(p.warnings.join('\n')).not.toContain('runs opus');
    // The same preview for a target that lists Opus names it, and clamps the level to Opus there.
    const keeps = await H.sm.handoffPreview(id, H.personal.id);
    expect(keeps.warnings).toContain(crossProviderModelLine('claude', H.personal.alias, 'opus'));
    expect(keeps.effort).toEqual(switchEffort('max', H.personal, 'opus').effort);

    await H.sm.continueOn(id, H.work.id, { mode: 'clean', acknowledgeCrossOrg: true });
    await H.waitFor(() => settled(H.state(id)) && H.state(id)!.accountId === H.work.id && H.log().length === 2, 'the Claude target');
    const argv = H.log()[1]!.argv;
    expect(argAfter(argv, '--model')).toBeUndefined();
    expect(argAfter(argv, '--effort')).toBe('high');
    expect(H.store.getConversation(id)!.model).toBeUndefined();
  });
});

describe('Grok → Grok', () => {
  it('takes a summary or a clean start, never the whole history (deferred); the target opens a new session in its own home', async () => {
    const other = addGrokHome(H.home, 'b');
    const grokB: Account = { ...grokAccount('acc-grok-b', 'grok-b'), configDir: other.configDir, origins: [{ kind: 'createdByApp' }], appOwned: true };
    H.accounts.push(grokB);
    const id = await grokSession();
    const source = segments(id)[0]!;
    const p = await H.sm.handoffPreview(id, grokB.id);
    expect(p).toMatchObject({
      recommendedMode: 'summary', configDiffs: [], mcpBefore: [], mcpAfter: [],
      unavailableModes: { full_history: handoffModeUnavailableReason('full_history', 'grok', 'grok', grokB.alias) },
      regenerateUnavailable: regenerateUnavailableReason('grok', grokB.alias),
    });
    expect(p).not.toHaveProperty('crossesProvider');   // the same provider: the organisation rule alone decides the notice
    await expect(H.sm.continueOn(id, grokB.id, { mode: 'full_history', acknowledgeCrossOrg: true })).rejects.toThrow(/another Grok account/);
    await H.sm.continueOn(id, grokB.id, { mode: 'summary', acknowledgeCrossOrg: true });
    await H.waitFor(() => prompts().length === 2 && settled(H.state(id)), 'the summary turn on the second home');
    expect(requests('session/close').map((m) => m.params.sessionId)).toEqual([source.claudeSessionId]);
    const seg1 = segments(id)[1]!;
    expect(seg1).toMatchObject({ provider: 'grok', accountId: grokB.id, configDir: other.configDir, handoffMode: 'summary', grokCwd: H.repo });
    expect(seg1.transcriptPath.startsWith(path.join(other.dir, 'sessions'))).toBe(true);
    expect(grokStarts().map((l) => l.grokHome)).toEqual([null, other.configDir]);
    expect(state(id)).toMatchObject({ provider: 'grok', accountId: grokB.id, contextWindow: 256_000 });
    expect(prompts()[1]![0]!.startsWith('Continuing a session from another account. Handoff summary:')).toBe(true);
    expect(fs.existsSync(source.transcriptPath)).toBe(true);   // the first home's session stays where it was
  });
});

describe('the provider acknowledgement', () => {
  it('is required for a change of provider even with the organisation confirmation off, both ways and for a regenerate', async () => {
    H.settings.confirmCrossOrgSwitch = false;
    const id = await claudeSession();
    const pid = H.log()[0]!.pid;
    for (const mode of ['summary', 'clean'] as const) {
      await expect(H.sm.continueOn(id, grok.id, { mode })).rejects.toThrow('Continuing on grok sends this conversation to xAI. Confirm the provider change first.');
    }
    expect(alive(pid)).toBe(true);
    // The same-provider move needs nothing with the confirmation off.
    expect(() => H.sm.assertCanContinueOn(id, H.work.id, { mode: 'full_history' })).not.toThrow();

    const g = await grokSession();
    expect(() => H.sm.assertCanContinueOn(g, H.personal.id, { mode: 'summary' }))
      .toThrow('Continuing on claude sends this conversation to Anthropic (claude, personal account). Confirm the provider change first.');
    await expect(H.sm.regenerateHandoffSummary(g, H.work.id)).rejects.toThrow('Regenerating on claude-work sends this conversation to Anthropic (Acme Ltd). Confirm the provider change first.');
    expect(grokStarts()).toHaveLength(1);
    expect(H.log()).toHaveLength(1);
  });
});

describe('/clear on a Grok session', () => {
  it('closes the old Grok session, opens a new id on the same account (cleared), and never touches the old session folder', async () => {
    const id = await grokSession();
    const old = segments(id)[0]!;
    const oldDir = path.dirname(old.transcriptPath);
    const before = fs.readFileSync(old.transcriptPath, 'utf8');
    const pid = state(id).pid!;
    await H.sm.clearContext(id);
    expect(alive(pid)).toBe(false);
    expect(requests('session/close').map((m) => m.params.sessionId)).toEqual([old.claudeSessionId]);
    const opened = requests('session/new').map((m) => m.params._meta.sessionId);
    expect(opened).toHaveLength(2);
    expect(opened[1]).toMatch(UUID_V7_RE);
    expect(opened[1]).not.toBe(old.claudeSessionId);
    expect(requests('session/resume')).toEqual([]);   // a new session, never the old one resumed: the context really is empty
    const [seg0, seg1] = segments(id);
    expect(seg0).toMatchObject({ id: old.id, endReason: 'manual' });
    expect(seg1).toMatchObject({
      provider: 'grok', accountId: grok.id, claudeSessionId: opened[1], grokCwd: H.repo, handoffMode: 'clean', cleared: true, index: 1,
    });
    expect(ofKind(id, 'account_switch')).toEqual([expect.objectContaining({ fromAccountId: grok.id, toAccountId: grok.id, cleared: true, handoffMode: 'clean' })]);
    expect(H.sm.lock.holder(opened[1]!)).toBe(`chat:${id}`);
    expect(H.sm.lock.holder(old.claudeSessionId)).toBeUndefined();
    expect(state(id)).toMatchObject({ phase: 'idle', provider: 'grok', accountId: grok.id });
    expect(prompts()).toEqual([['hello grok']]);   // MuxCode invents no first message
    expect(fs.existsSync(oldDir)).toBe(true);
    expect(fs.readFileSync(old.transcriptPath, 'utf8')).toBe(before);

    // The rest of the line goes into the fresh context; a refused command there is refused before anything stops.
    const pid2 = state(id).pid!;
    await expect(H.sm.clearContext(id, { message: '/always-approve' })).rejects.toThrow(grokSlashRefusal('/always-approve')!);
    expect(alive(pid2)).toBe(true);
    await H.sm.clearContext(id, { message: 'Plan the berth screen' });
    await H.waitFor(() => prompts().length === 2 && settled(H.state(id)), 'the first prompt of the fresh context');
    expect(prompts()[1]).toEqual(['Plan the berth screen']);
    expect(segments(id)).toHaveLength(3);
    expect(H.store.getConversation(id)!.title).toBe('hello grok');
  });

  it('a reload stitches the cleared segments with the clear seam, each from its own updates.jsonl', async () => {
    const id = await grokSession();
    await H.sm.clearContext(id, { message: 'second context' });
    await H.waitFor(() => prompts().length === 2 && settled(H.state(id)), 'the second context\'s turn');
    await H.restart();
    const opened = await H.sm.open(id);
    expect(opened.items.filter((i) => i.kind === 'user').map((u) => [(u as { text: string }).text, u.segmentIndex])).toEqual([['hello grok', 0], ['second context', 1]]);
    expect(opened.items.find((i) => i.kind === 'account_switch')).toMatchObject({ cleared: true, handoffMode: 'clean', segmentIndex: 1 });
  });
});
