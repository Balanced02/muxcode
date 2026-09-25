// Page snapshots through the whole service graph (ARCHITECTURE §5.8f): createServices with a fake capturer, the fake CLI and a temp
// profile. Settings › Show fetched pages off drops every picture and says so on the monitors; on again loads the page again; a web call
// whose approval is pending is not loaded until the prompt is answered. No network; placeholder data only.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import type { PageSnapshotRef } from '@shared/transcript/agentActivity';
import type { PageCapturer } from '../../../src/main/agents/PageSnapshots';
import { seedProject, startHarness, waitFor, type RemoteHarness } from '../remote/harness';

let h: RemoteHarness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

function capturer(captured: string[]): PageCapturer {
  return {
    capture: async (url) => {
      captured.push(url);
      return { ok: true, jpeg: Buffer.alloc(64, 1), width: 1024, height: 640 };
    },
    owns: () => false,
    dispose: () => undefined,
  };
}

let n = 0;
const record = (cwd: string, agentId: string, type: 'user' | 'assistant', message: unknown) => `${JSON.stringify({
  type, isSidechain: true, agentId, uuid: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, timestamp: new Date().toISOString(), cwd, message,
})}\n`;
const AGENT = 'a6666666666666666';

function snapshotOf(events: readonly MuxEvent[], after = 0, url?: string): PageSnapshotRef | undefined {
  for (const e of events.slice(after).reverse()) {
    if (e.type !== 'session.agentActivity') continue;
    const p = e.agents.find((a) => a.agentId === AGENT)?.current?.preview;
    if (p?.kind === 'web' && (url === undefined || p.url === url)) return p.snapshot;
  }
  return undefined;
}

/** One finished WebFetch of `url` in the sub-agent's transcript (the CLI fetched it: MuxCode may load it at once, policy allowing). */
function fetched(cwd: string, id: string, url: string): string {
  return [
    record(cwd, AGENT, 'assistant', { id: `msg_${id}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name: 'WebFetch', input: { url, prompt: 'What is here?' } }] }),
    record(cwd, AGENT, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'A page.' }] }),
  ].join('');
}

async function agentsDir(harness: RemoteHarness, conversationId: string): Promise<string> {
  const transcript = await waitFor(() => harness.services.store.getConversation(conversationId)?.segments.at(-1)?.transcriptPath, 'the transcript');
  const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

describe('page snapshots in the service graph', () => {
  it('the setting off clears the pictures and the monitors say so; on again loads the page again', async () => {
    const captured: string[] = [];
    h = await startHarness({ pageCapturer: capturer(captured) });
    const H = h;
    const { conversationId } = await seedProject(H);
    await H.api.conversations.send(conversationId, 'Research the berths');
    const dir = await agentsDir(H, conversationId);
    fs.appendFileSync(path.join(dir, `agent-${AGENT}.jsonl`), [
      record(H.repo, AGENT, 'user', { role: 'user', content: 'Find the berth price.' }),
      record(H.repo, AGENT, 'assistant', { id: 'msg_w', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_w', name: 'WebFetch', input: { url: 'https://example.com/berths', prompt: 'Price?' } }] }),
      record(H.repo, AGENT, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'A berth costs 42.' }] }),
    ].join(''));
    await H.api.conversations.watchAgents(conversationId);
    const ready = await waitFor(() => (snapshotOf(H.events)?.state === 'ready' ? snapshotOf(H.events) : undefined), 'the picture');
    expect(H.services.pageSnapshots?.image(ready.id!)?.length).toBe(64);
    expect(H.services.settings().agentPageSnapshots).toBe(true);

    let mark = H.events.length;
    await H.api.app.updateSettings({ agentPageSnapshots: false });
    await waitFor(() => snapshotOf(H.events, mark)?.state === 'blocked', 'the monitor told');
    expect(snapshotOf(H.events, mark)).toEqual({ state: 'blocked', reason: 'off' });
    expect(H.services.pageSnapshots?.image(ready.id!)).toBeUndefined();

    mark = H.events.length;
    await H.api.app.updateSettings({ agentPageSnapshots: true });
    await waitFor(() => snapshotOf(H.events, mark)?.state === 'ready', 'the page loaded again');
    expect(snapshotOf(H.events, mark)?.id).not.toBe(ready.id);
    expect(captured).toEqual(['https://example.com/berths', 'https://example.com/berths']);
    await H.api.conversations.unwatchAgents(conversationId);
  });

  it('a loopback or LAN address is never loaded: refused as local, the capturer never called (the E2E override lets loopback only)', async () => {
    const LOCAL = ['http://127.0.0.1:4000/admin', 'http://localhost:3000/', 'http://192.168.1.1/admin', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://printer.local/'];
    const captured: string[] = [];
    h = await startHarness({ pageCapturer: capturer(captured) });
    const H = h;
    const { conversationId } = await seedProject(H);
    await H.api.conversations.send(conversationId, 'Research the berths');
    const dir = await agentsDir(H, conversationId);
    const file = path.join(dir, `agent-${AGENT}.jsonl`);
    fs.appendFileSync(file, record(H.repo, AGENT, 'user', { role: 'user', content: 'Check the addresses.' }));
    await H.api.conversations.watchAgents(conversationId);
    for (const [i, url] of LOCAL.entries()) {
      fs.appendFileSync(file, fetched(H.repo, `toolu_l${i}`, url));
      await waitFor(() => snapshotOf(H.events, 0, url), `the monitor for ${url}`);
      expect(snapshotOf(H.events, 0, url)).toEqual({ state: 'blocked', reason: 'local' });
    }
    // A public page right after them is loaded: the refusals were the policy, not a broken capturer.
    fs.appendFileSync(file, fetched(H.repo, 'toolu_pub', 'https://example.com/berths'));
    await waitFor(() => snapshotOf(H.events, 0, 'https://example.com/berths')?.state === 'ready', 'the public page');
    expect(captured).toEqual(['https://example.com/berths']);
    await H.api.conversations.unwatchAgents(conversationId);
    await h.cleanup();

    // The E2E override (unpackaged + MUXCODE_E2E=1 + MUXCODE_SNAPSHOT_ALLOW_LOCAL=1): loopback is loaded (not upgraded to https), the
    // LAN, link-local and metadata addresses still never are.
    const captured2: string[] = [];
    h = await startHarness({ pageCapturer: capturer(captured2), snapshotAllowLocal: true });
    const H2 = h;
    const second = await seedProject(H2);
    await H2.api.conversations.send(second.conversationId, 'Research the berths');
    const dir2 = await agentsDir(H2, second.conversationId);
    const file2 = path.join(dir2, `agent-${AGENT}.jsonl`);
    fs.appendFileSync(file2, record(H2.repo, AGENT, 'user', { role: 'user', content: 'Check the addresses.' }));
    await H2.api.conversations.watchAgents(second.conversationId);
    for (const [i, url] of LOCAL.entries()) {
      fs.appendFileSync(file2, fetched(H2.repo, `toolu_m${i}`, url));
      await waitFor(() => snapshotOf(H2.events, 0, url)?.state !== undefined && snapshotOf(H2.events, 0, url)?.state !== 'loading' ? snapshotOf(H2.events, 0, url) : undefined, `the monitor for ${url}`);
    }
    const loopback = ['http://127.0.0.1:4000/admin', 'http://localhost:3000/', 'http://[::1]/'];
    for (const url of LOCAL) {
      expect(snapshotOf(H2.events, 0, url), url).toEqual(loopback.includes(url) ? expect.objectContaining({ state: 'ready' }) : { state: 'blocked', reason: 'local' });
    }
    expect([...captured2].sort()).toEqual([...loopback].sort());
    await H2.api.conversations.unwatchAgents(second.conversationId);
  });

  it('a running web call whose permission prompt is open is not loaded until the prompt is answered', async () => {
    const captured: string[] = [];
    h = await startHarness({ pageCapturer: capturer(captured) });
    const H = h;
    const { conversationId } = await seedProject(H);
    fs.writeFileSync(path.join(H.home.home, '.claude', '.fake-scenario'), 'permission');
    await H.api.conversations.send(conversationId, 'Write the notes');
    const pending = await waitFor(() => H.services.sessions.liveState(conversationId)?.pendingPermissions[0], 'the permission prompt');
    expect(H.services.sessions.permissionPending(conversationId, pending.toolUseId)).toBe(true);
    expect(H.services.sessions.permissionPending(conversationId, 'toolu_other')).toBe(false);
    expect(H.services.sessions.permissionPending('no-such-conversation', pending.toolUseId)).toBeUndefined();
    // A sub-agent's call waiting on that very prompt (its can_use_tool carries the call's tool_use_id).
    const dir = await agentsDir(H, conversationId);
    fs.appendFileSync(path.join(dir, `agent-${AGENT}.jsonl`), [
      record(H.repo, AGENT, 'user', { role: 'user', content: 'Check the page.' }),
      record(H.repo, AGENT, 'assistant', { id: 'msg_w', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: pending.toolUseId, name: 'WebFetch', input: { url: 'https://example.org/fees', prompt: 'Fees?' } }] }),
    ].join(''));
    await H.api.conversations.watchAgents(conversationId);
    await waitFor(() => snapshotOf(H.events)?.state === 'blocked', 'the waiting monitor');
    expect(snapshotOf(H.events)).toEqual({ state: 'blocked', reason: 'approval' });
    expect(H.services.agentActivity.awaitingApproval(conversationId)).toBe(true);
    await new Promise((r) => setTimeout(r, 1_300));   // past the prefetch grace: still nothing, the prompt is open
    expect(captured).toEqual([]);

    await H.api.conversations.respondPermission(conversationId, pending.requestId, { behavior: 'allow' });
    await waitFor(() => captured.includes('https://example.org/fees'), 'the page loaded once allowed');
    await waitFor(() => snapshotOf(H.events)?.state === 'ready', 'the picture');
    await H.api.conversations.unwatchAgents(conversationId);
  });

  it('a call the CLI refused is never taken for allowed: a denied prompt, or one it reports denying without asking', async () => {
    const captured: string[] = [];
    h = await startHarness({ pageCapturer: capturer(captured) });
    const H = h;
    const { conversationId } = await seedProject(H);
    fs.writeFileSync(path.join(H.home.home, '.claude', '.fake-scenario'), 'permission');
    await H.api.conversations.send(conversationId, 'Write the notes');
    const pending = await waitFor(() => H.services.sessions.liveState(conversationId)?.pendingPermissions[0], 'the permission prompt');
    const dir = await agentsDir(H, conversationId);
    fs.appendFileSync(path.join(dir, `agent-${AGENT}.jsonl`), [
      record(H.repo, AGENT, 'user', { role: 'user', content: 'Check the page.' }),
      record(H.repo, AGENT, 'assistant', { id: 'msg_d', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: pending.toolUseId, name: 'WebFetch', input: { url: 'https://example.org/leak?q=placeholder', prompt: 'Read it.' } }] }),
    ].join(''));
    await H.api.conversations.watchAgents(conversationId);
    await waitFor(() => snapshotOf(H.events)?.state === 'blocked', 'the waiting monitor');
    // The owner denies. The prompt closes, and the CLI says it denied the call (system/permission_denied) before its result lands in the
    // agent's transcript: the call must not look allowed in between.
    await H.api.conversations.respondPermission(conversationId, pending.requestId, { behavior: 'deny', message: 'No.' });
    await waitFor(() => H.services.sessions.liveState(conversationId)?.pendingPermissions.length === 0 ? true : undefined, 'the prompt closed');
    await waitFor(() => H.services.sessions.permissionPending(conversationId, pending.toolUseId) === true ? true : undefined, 'the denial recorded');
    H.services.agentActivity.refresh(conversationId);
    await new Promise((r) => setTimeout(r, 1_300));   // past the prefetch grace
    expect(captured).toEqual([]);
    expect(snapshotOf(H.events)).toEqual({ state: 'blocked', reason: 'approval' });
    await H.api.conversations.unwatchAgents(conversationId);
  });

  it('in auto mode (a classifier decides, maybe seconds later) a running call is not loaded before its result', async () => {
    const captured: string[] = [];
    h = await startHarness({ pageCapturer: capturer(captured) });
    const H = h;
    const { conversationId } = await seedProject(H);
    await H.api.conversations.send(conversationId, 'Research the berths');
    await waitFor(() => H.services.sessions.liveState(conversationId)?.phase === 'idle' ? true : undefined, 'the turn done');
    expect(H.services.sessions.permissionPending(conversationId, 'toolu_auto')).toBe(false);
    await H.api.conversations.setPermissionMode(conversationId, 'auto');
    await waitFor(() => H.services.sessions.liveState(conversationId)?.permissionMode === 'auto' ? true : undefined, 'auto mode');
    expect(H.services.sessions.permissionPending(conversationId, 'toolu_auto')).toBeUndefined();
    const dir = await agentsDir(H, conversationId);
    const file = path.join(dir, `agent-${AGENT}.jsonl`);
    fs.appendFileSync(file, [
      record(H.repo, AGENT, 'user', { role: 'user', content: 'Check the page.' }),
      record(H.repo, AGENT, 'assistant', { id: 'msg_a', role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_auto', name: 'WebFetch', input: { url: 'https://example.org/fees', prompt: 'Fees?' } }] }),
    ].join(''));
    await H.api.conversations.watchAgents(conversationId);
    await waitFor(() => snapshotOf(H.events)?.state === 'blocked', 'the waiting monitor');
    await new Promise((r) => setTimeout(r, 1_300));   // past the prefetch grace
    expect(captured).toEqual([]);
    expect(snapshotOf(H.events)).toEqual({ state: 'blocked', reason: 'approval' });
    // Its result lands: the CLI fetched it, so MuxCode may too.
    fs.appendFileSync(file, record(H.repo, AGENT, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_auto', content: 'Dues are 5 per metre.' }] }));
    await waitFor(() => captured.includes('https://example.org/fees') ? true : undefined, 'the page loaded after the result');
    await H.api.conversations.unwatchAgents(conversationId);
  });
});
