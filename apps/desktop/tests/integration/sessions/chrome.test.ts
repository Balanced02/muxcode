// Claude in Chrome against the fake CLI (TF 5.13, ARCHITECTURE §5.8 Claude in Chrome / Tool images). Covers: --chrome on every spawn of
// a session that has it (created from the setting), the connection check and picking a browser through mcp_call, turning it on or off
// restarting an idle process (and waiting for a running turn), a process whose account can't wire it, the per-site permission and the
// screenshot stored as an image URL. Nothing here touches a real profile, a real browser or the real CLI.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { CHROME_NOT_WIRED_MESSAGE, CHROME_OFF_NOTE, CHROME_ON_NOTE, CHROME_PENDING_NOTE } from '../../../src/main/sessions/SessionManager';
import { ToolImageStore } from '../../../src/main/sessions/toolImages';
import { setScenario } from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

let H: Harness;
beforeEach(async () => {
  H = await makeHarness();
});
afterEach(async () => {
  await H.cleanup();
});

type Kind<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;
const ofKind = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) => items.filter((i): i is Kind<K> => i.kind === kind);
const notes = (id: string) => ofKind(H.items(id), 'system_note').map((n) => n.text);
const BROWSERS = [
  { deviceId: 'dev-work', name: 'Chrome · Work', osPlatform: 'macOS', isLocal: true },
  { deviceId: 'dev-review', name: 'Chrome · Review', osPlatform: 'macOS', isLocal: true },
];

describe('Claude in Chrome sessions', () => {
  it('a session created with the setting on starts with --chrome, checks its browsers once, and can pick one (saved for the account)', async () => {
    H.settings.claudeInChrome = true;
    H.extraEnv.FAKE_CLAUDE_CHROME_BROWSERS = JSON.stringify(BROWSERS);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(conv.chrome).toBe(true);
    expect(H.sm.terminalCommand(conv.id)).toMatch(/ claude --chrome$/);

    await H.sendAndWait(conv.id, 'Hello');
    expect(H.log()[0]!.argv).toContain('--chrome');
    const checked = await H.waitFor(() => (H.state(conv.id)?.chrome?.status === 'connected' ? H.state(conv.id)!.chrome : undefined), 'the automatic check');
    expect(checked).toMatchObject({ launched: true, status: 'connected', browsers: BROWSERS });
    expect(checked!.pairedDeviceId).toBeUndefined();
    expect(H.state(conv.id)!.mcpServers?.map((s) => s.name)).toContain('claude-in-chrome');

    const picked = await H.sm.selectChromeBrowser(conv.id, 'dev-review');
    expect(picked).toMatchObject({ status: 'connected', pairedDeviceId: 'dev-review' });
    await expect(H.sm.selectChromeBrowser(conv.id, 'dev-gone')).rejects.toThrow(/No connected browser/);

    // No browser connected any more: the check says so in the CLI's words.
    H.settings.claudeInChrome = false;
    const other = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(other.chrome).toBeUndefined();
    expect(await H.sm.checkChrome(other.id)).toBeUndefined();
  });

  it('turning Chrome on restarts an idle process with --chrome (resuming the session), off restarts it without', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const first = await H.sendAndWait(conv.id, 'Hello');
    expect(H.log()[0]!.argv).not.toContain('--chrome');
    expect(first.chrome).toBeUndefined();

    await H.sm.setChrome(conv.id, true);
    await H.waitFor(() => (H.log().length >= 2 && H.state(conv.id)?.chrome?.launched ? true : undefined), 'the restart with Chrome');
    expect(alive(first.pid)).toBe(false);
    expect(H.log()[1]!.argv).toEqual(expect.arrayContaining(['--chrome', '--resume']));
    expect(notes(conv.id)).toContain(CHROME_ON_NOTE);
    expect(H.store.getConversation(conv.id)!.chrome).toBe(true);
    expect(await H.sm.checkChrome(conv.id)).toMatchObject({ launched: true, status: 'connected', browsers: [{ deviceId: 'fake-chrome-1', name: 'Chrome' }] });

    await H.sm.setChrome(conv.id, true);                              // already on: nothing restarts
    expect(H.log()).toHaveLength(2);

    await H.sm.setChrome(conv.id, false);
    await H.waitFor(() => (H.log().length >= 3 && H.state(conv.id)?.pid && !H.state(conv.id)?.chrome ? true : undefined), 'the restart without Chrome');
    expect(H.log()[2]!.argv).not.toContain('--chrome');
    expect(notes(conv.id)).toContain(CHROME_OFF_NOTE);
    expect(H.store.getConversation(conv.id)!.chrome).toBeUndefined();
  });

  it('a running turn defers the restart to its end; turning it back first cancels the restart', async () => {
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '10000';
    setScenario(H.defaultProfile.dir, 'slow');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Take your time');
    const running = await H.waitFor(() => (H.state(conv.id)?.phase === 'running' ? H.state(conv.id) : undefined), 'the running turn');

    await H.sm.setChrome(conv.id, true);
    expect(H.state(conv.id)!.chrome).toMatchObject({ launched: false, pending: true });
    expect(notes(conv.id)).toContain(CHROME_PENDING_NOTE);
    await H.sm.setChrome(conv.id, false);                             // changed back before the turn ended
    expect(H.state(conv.id)!.chrome?.pending).toBeFalsy();
    await H.sm.setChrome(conv.id, true);
    expect(H.log()).toHaveLength(1);
    expect(alive(running.pid)).toBe(true);

    setScenario(H.defaultProfile.dir, null);
    await H.sm.interrupt(conv.id);
    await H.waitFor(() => (H.log().length >= 2 && H.state(conv.id)?.chrome?.launched ? true : undefined), 'the deferred restart');
    expect(H.log()[1]!.argv).toContain('--chrome');
    expect(H.state(conv.id)!.chrome?.pending).toBeFalsy();
  });

  it("an account Claude Code doesn't wire Chrome for reads as unavailable; an idle process without Chrome answers no check", async () => {
    H.settings.claudeInChrome = true;
    H.extraEnv.FAKE_CLAUDE_CHROME_UNWIRED = '1';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    const state = await H.waitFor(() => (H.state(conv.id)?.chrome?.status ? H.state(conv.id)!.chrome : undefined), 'the chrome state');
    expect(state).toMatchObject({ launched: true, status: 'unavailable', message: CHROME_NOT_WIRED_MESSAGE });
    expect(await H.sm.checkChrome(conv.id)).toMatchObject({ status: 'unavailable', message: expect.stringMatching(/not connected: claude-in-chrome/) });
    await expect(H.sm.selectChromeBrowser(conv.id, 'x')).rejects.toThrow(/Couldn't|not connected|No connected/);
  });

  it('asks per site, "Allow on example.com for this session" covers the next action, and the screenshot is an image URL on the item', async () => {
    const store = new ToolImageStore({ dir: path.join(H.userData, 'cache', 'tool-images') });
    H.toolImages = (image) => store.put(image);
    await H.restart();
    H.toolImages = (image) => store.put(image);
    setScenario(H.defaultProfile.dir, 'chrome');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setChrome(conv.id, true);
    await H.sm.send(conv.id, 'Open the pricing page');
    const asking = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'the site permission');
    expect(asking).toMatchObject({
      toolName: 'mcp__claude-in-chrome__navigate', description: 'Allow Claude in Chrome to navigate on example.com?',
      suggestions: [{ type: 'addRules', rules: [{ toolName: 'ClaudeInChromeDomain', ruleContent: 'example.com' }], behavior: 'allow', destination: 'session' }],
    });
    await H.sm.respondPermission(conv.id, asking.requestId, { behavior: 'allow', updatedPermissions: asking.suggestions });
    await H.waitFor(() => (H.state(conv.id)?.phase === 'idle' && ofKind(H.items(conv.id), 'turn_result').length ? true : undefined), 'the turn');
    expect(H.state(conv.id)!.pendingPermissions).toEqual([]);          // the screenshot on the same site did not ask again

    const tools = ofKind(H.items(conv.id), 'tool_use');
    expect(tools.map((t) => [t.name, t.status])).toEqual([['mcp__claude-in-chrome__navigate', 'done'], ['mcp__claude-in-chrome__computer', 'done']]);
    const images = tools[1]!.result!.images!;
    expect(images).toEqual([{ src: expect.stringMatching(/^muxcode-image:\/\/tool\/[0-9a-f]{64}\.png$/), mediaType: 'image/png' }]);
    const file = await store.fileFor(images[0]!.src);
    expect(file && fs.readFileSync(file).subarray(1, 4).toString()).toBe('PNG');
    expect(JSON.stringify(H.items(conv.id))).not.toContain('iVBORw0KGgo');   // never the base64

    // History read back from the transcript finds the same image URL.
    await H.restart();
    H.toolImages = (image) => store.put(image);
    const opened = await H.sm.open(conv.id);
    const reread = ofKind(opened.items, 'tool_use').find((t) => t.name === 'mcp__claude-in-chrome__computer');
    expect(reread?.result?.images).toEqual(images);
  });
});
