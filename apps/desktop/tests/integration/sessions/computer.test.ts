// Computer control in SessionManager against the fake CLI (ARCHITECTURE §5.21, plan §5.1), first with a scripted host (SessionManager's own
// rules), then with the real ComputerService over the fake helper (the whole view-only path).
//
// SessionManager: a session with computer control on declares muxcode-computer in the SAME initialize as muxcode-browser; its mcp_message
// traffic reaches the server; every can_use_tool for its own tools is allowed at once (no CLI card, no "Always allow"), a name under the
// prefix it doesn't know is denied, and so is a call from a process that no longer has the server; the synthetic card is MuxCode's own
// (never answered to the CLI), takes exactly one of its offered grants, holds a phone to `see`, and is withdrawn by an interrupt, a Stop and
// the process's exit; turning it on or off restarts an idle process with the right note.
// End to end: the default `computer` scenario (list_apps → request_access → screenshot) with the card, the image, the live state and the
// audit; a never-listed app refused with no card; bypass mode granting without one; two sessions on different accounts looking at once
// (viewing holds no lock); Stop taking the grants back.
// The manifests (TF 5.14): the CLI replays both from the one initialize, with no handshake, the real tool list's flags as each tool's
// `_meta` (list_apps, request_access and screenshot up front, a searchHint on the rest); a CLI whose client asks another protocol
// version reports them mismatched, and both servers connect through the live handshake all the same, with the log saying so.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { computerPolicyDocument, type ComputerAccessRequest, type ComputerLevel } from '@shared/computer';
import { listedTool, type McpListedTool, type McpToolResult } from '../../../src/main/browser/mcpServer';
import { ComputerAudit } from '../../../src/main/computer/audit';
import { ComputerService } from '../../../src/main/computer/ComputerService';
import { computerToolList } from '../../../src/main/computer/computerTools';
import { COMPUTER_DISCONNECTED_MESSAGE, COMPUTER_UNKNOWN_TOOL_MESSAGE, NOTHING_ALLOWED } from '../../../src/main/computer/messages';
import { ComputerRules } from '../../../src/main/computer/rules';
import {
  COMPUTER_OFF_NOTE, COMPUTER_ON_NOTE, COMPUTER_PHONE_SEE_ONLY_MESSAGE, computerPickMessage,
  type ComputerAccessAnswer, type ComputerCallContext, type SessionComputerHost,
} from '../../../src/main/sessions/SessionManager';
import { setScenario } from '../../fixtures/home.mjs';
import { ComputerHarness, FAST } from '../computer/harness';
import { makeHarness, type Harness } from './harness';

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
const answersIn = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
  .map((l) => JSON.parse(l) as { toolName: string; decision: Record<string, unknown> }) : []);
const turnDone = (id: string, n = 1) => H.waitFor(() => (H.state(id)?.phase === 'idle' && ofKind(H.items(id), 'turn_result').length >= n ? true : undefined), 'the turn');
const PREVIEW = { bundleId: 'com.apple.Preview', teamId: null, name: 'Preview', platform: true, signed: true };
const HARBOR_BROWSER = {
  hasProfile: (id: string) => id === 'profile-harbor-0001', tools: () => [{ name: 'tabs', description: 'tabs', inputSchema: { type: 'object' } }],
  instructions: 'browser (test)', version: '9.9.9', call: async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }), siteFor: () => undefined,
  release: async () => undefined,
};
/** SessionManager's manifest diagnostics (TF 5.14) among the console.warn calls a spy saw. */
const manifestWarnings = (warn: { mock: { calls: unknown[][] } }) =>
  warn.mock.calls.filter(([m]) => typeof m === 'string' && m.startsWith('[SessionManager] sdk MCP manifest'));

/** A host that records calls and asks the owner through ctx.ask for request_access, offering `offer`. */
function scriptedComputer(o: { offer?: ComputerLevel[] } = {}) {
  const calls: { tool: string; args: Record<string, unknown>; ctx: ComputerCallContext }[] = [];
  const answers: ComputerAccessAnswer[] = [];
  const released: [string, string][] = [];
  const turns: string[] = [];
  const host: SessionComputerHost = {
    declared: (c) => H.settings.computerControl === true && c.computer === true,
    tools: () => ['list_apps', 'request_access', 'screenshot'].map((name) => ({ name, description: `${name} tool`, inputSchema: { type: 'object', properties: {} } })),
    instructions: "MuxCode's computer control (test).",
    version: '9.9.9',
    async call(ctx, tool, args): Promise<McpToolResult> {
      calls.push({ tool, args, ctx });
      if (tool !== 'request_access') return { content: [{ type: 'text', text: `${tool} ran` }] };
      const req: ComputerAccessRequest = { app: PREVIEW, asked: 'see', options: o.offer ?? ['see'], reason: String(args.reason ?? ''), warnings: [] };
      const answer = await ctx.ask(req, ctx.signal);
      answers.push(answer);
      return { content: [{ type: 'text', text: JSON.stringify(answer) }] };
    },
    async release(conversationId, why) {
      released.push([conversationId, why]);
    },
    turnEnded: (conversationId) => void turns.push(conversationId),
  };
  return { host, calls, answers, released, turns };
}

const scripted = (calls: { tool: string; args?: Record<string, unknown> }[]) => {
  H.extraEnv.FAKE_CLAUDE_COMPUTER_CALLS = JSON.stringify(calls);
};
const ASK = { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'see', reason: 'To read the chart.' } };

describe('computer control in SessionManager (scripted host)', () => {
  it('declares muxcode-computer beside muxcode-browser in one initialize, allows its calls at once and never shows the CLI card', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const computer = scriptedComputer();
    H.computer = computer.host;
    H.browser = HARBOR_BROWSER;
    const permissionsLog = path.join(H.userData, 'permissions.log');
    H.extraEnv.FAKE_CLAUDE_PERMISSIONS_LOG = permissionsLog;
    H.settings.computerControl = true;
    H.settings.computerNewSessions = true;
    H.settings.defaultBrowserProfileId = 'profile-harbor-0001';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(conv.computer).toBe(true);
    scripted([{ tool: 'list_apps' }, { tool: 'screenshot', args: { app: 'com.apple.Preview' } }]);
    setScenario(H.defaultProfile.dir, 'computer');
    await H.sendAndWait(conv.id, 'Look at the report');
    const servers = H.state(conv.id)!.mcpServers ?? [];
    expect(servers.find((s) => s.name === 'muxcode-computer')).toMatchObject({ status: 'connected' });
    expect(servers.find((s) => s.name === 'muxcode-browser')).toMatchObject({ status: 'connected' });
    expect(computer.calls.map((c) => c.tool)).toEqual(['list_apps', 'screenshot']);
    expect(computer.calls[0]!.ctx).toMatchObject({ conversationId: conv.id, accountId: H.personal.id, accountAlias: 'claude', permissionMode: 'default' });
    expect(computer.calls[0]!.ctx.toolUseId).toMatch(/^toolu_/);
    // The CLI asked can_use_tool for both and MuxCode allowed them at once: plain allows, no lasting rule, and no card on screen.
    expect(answersIn(permissionsLog).map((a) => [a.toolName, a.decision.behavior, 'updatedPermissions' in a.decision])).toEqual([
      ['mcp__muxcode-computer__list_apps', 'allow', false], ['mcp__muxcode-computer__screenshot', 'allow', false],
    ]);
    const cards = H.events.flatMap((e) => (e.type === 'session.state' && e.state.conversationId === conv.id ? e.state.pendingPermissions : []));
    expect(cards).toEqual([]);
    expect(H.state(conv.id)!.computer).toMatchObject({ connected: true, grants: [], phase: 'idle', holdsLock: false });
    // The turn's end is the host's to know (the lock goes then).
    expect(computer.turns).toContain(conv.id);
    // Both manifests were parked and replayed: no handshake over mcp_message, so nothing to warn about.
    expect(manifestWarnings(warn)).toEqual([]);
  });

  it('a CLI whose client asks another protocol version reports both manifests mismatched; the live handshake connects both anyway', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const computer = scriptedComputer();
      H.computer = computer.host;
      H.browser = HARBOR_BROWSER;
      H.settings.computerControl = true;
      H.settings.computerNewSessions = true;
      H.settings.defaultBrowserProfileId = 'profile-harbor-0001';
      H.extraEnv.FAKE_CLAUDE_MCP_CLIENT_PROTOCOL = '2025-06-18';
      scripted([{ tool: 'list_apps' }]);
      const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
      // The first turn needs no tool: a live handshake may still be under way when it starts (the CLI's first turn can lack the tools).
      await H.sendAndWait(conv.id, 'Hello');
      setScenario(H.defaultProfile.dir, 'computer');
      await H.sendAndWait(conv.id, 'Look at the report');
      expect(H.log()).toHaveLength(1);
      const servers = H.state(conv.id)!.mcpServers ?? [];
      expect(servers.find((s) => s.name === 'muxcode-computer')).toMatchObject({ status: 'connected' });
      expect(servers.find((s) => s.name === 'muxcode-browser')).toMatchObject({ status: 'connected' });
      expect(computer.calls.map((c) => c.tool)).toEqual(['list_apps']);
      const warned = manifestWarnings(warn);
      expect(warned).toHaveLength(4);
      expect(warned).toEqual(expect.arrayContaining([
        ['[SessionManager] sdk MCP manifest not used', 'muxcode-browser', 'protocol_version_mismatch'],
        ['[SessionManager] sdk MCP manifest not used', 'muxcode-computer', 'protocol_version_mismatch'],
        ['[SessionManager] sdk MCP manifest not replayed; live handshake', 'muxcode-browser'],
        ['[SessionManager] sdk MCP manifest not replayed; live handshake', 'muxcode-computer'],
      ]));
    } finally {
      warn.mockRestore();
    }
  });

  it('tells the host of every permission mode change, so what bypass mode granted goes when the session leaves it', async () => {
    const computer = scriptedComputer();
    const modes: [string, string][] = [];
    H.computer = { ...computer.host, permissionModeChanged: (id, mode) => void modes.push([id, mode]) };
    H.settings.computerControl = true;
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(modes.filter(([id]) => id === conv.id).map(([, m]) => m)).toEqual(['default']);
    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');
    await H.waitFor(() => (H.state(conv.id)?.permissionMode === 'bypassPermissions' && H.state(conv.id)?.phase === 'idle' ? true : undefined), 'bypass');
    await H.sm.setPermissionMode(conv.id, 'default');
    await H.waitFor(() => (modes.at(-1)?.[1] === 'default' ? true : undefined), 'the host told of default');
    // Told once per change, not on every state event.
    expect(modes.filter(([id]) => id === conv.id).map(([, m]) => m)).toEqual(['default', 'bypassPermissions', 'default']);
  });

  it('denies a tool under its prefix that is not its own, with no card', async () => {
    const computer = scriptedComputer();
    H.computer = computer.host;
    H.settings.computerControl = true;
    const permissionsLog = path.join(H.userData, 'permissions.log');
    H.extraEnv.FAKE_CLAUDE_PERMISSIONS_LOG = permissionsLog;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setComputer(conv.id, true);
    scripted([{ tool: 'format_disk', args: {} }]);
    setScenario(H.defaultProfile.dir, 'computer');
    await H.sendAndWait(conv.id, 'Go');
    expect(computer.calls).toEqual([]);
    expect(answersIn(permissionsLog).map((a) => [a.toolName, a.decision.behavior, a.decision.message])).toEqual([
      ['mcp__muxcode-computer__format_disk', 'deny', COMPUTER_UNKNOWN_TOOL_MESSAGE],
    ]);
  });

  it('the card is MuxCode’s own: one offered grant, a phone held to see, never answered to the CLI', async () => {
    const computer = scriptedComputer({ offer: ['see', 'click'] });
    H.computer = computer.host;
    H.settings.computerControl = true;
    const permissionsLog = path.join(H.userData, 'permissions.log');
    H.extraEnv.FAKE_CLAUDE_PERMISSIONS_LOG = permissionsLog;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setComputer(conv.id, true);
    scripted([ASK, ASK, ASK]);
    setScenario(H.defaultProfile.dir, 'computer');
    await H.sm.send(conv.id, 'Look at the report');

    const card = await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer), 'the card');
    expect(card).toMatchObject({
      toolName: 'mcp__muxcode-computer__request_access', displayName: 'Computer', title: 'Let Claude see Preview?',
      description: 'Allow Claude to see Preview for this session?', computer: { app: PREVIEW, asked: 'see', options: ['see', 'click'] },
      suggestions: [
        { type: 'muxcodeComputerGrant', bundleId: 'com.apple.Preview', teamId: null, level: 'see', destination: 'session' },
        { type: 'muxcodeComputerGrant', bundleId: 'com.apple.Preview', teamId: null, level: 'click', destination: 'session' },
      ],
    });
    expect(card.requestId).toMatch(/^computer-/);
    expect(H.state(conv.id)!.phase).toBe('requires_action');
    const [see, click] = card.suggestions as unknown[];
    // Refused: a plain allow, two grants, one the card did not offer, and a phone above see.
    await expect(H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow' })).rejects.toThrow(computerPickMessage('Preview'));
    await expect(H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow', updatedPermissions: [see, click] })).rejects.toThrow(computerPickMessage('Preview'));
    await expect(H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow', updatedPermissions: [{ ...(see as object), level: 'type' }] }))
      .rejects.toThrow(computerPickMessage('Preview'));
    await expect(H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow', updatedPermissions: [click] }, { owner: 'remote:dev-1' }))
      .rejects.toThrow(COMPUTER_PHONE_SEE_ONLY_MESSAGE);
    expect(H.state(conv.id)!.pendingPermissions).toHaveLength(1);
    // The owner's pick.
    await H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow', updatedPermissions: [click] });
    const second = await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer && p.requestId !== card.requestId), 'the second card');
    await H.sm.respondPermission(conv.id, second.requestId, { behavior: 'allow', updatedPermissions: [(second.suggestions as unknown[])[0]] }, { owner: 'remote:dev-1' });
    const third = await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer && ![card.requestId, second.requestId].includes(p.requestId)), 'the third card');
    await H.sm.respondPermission(conv.id, third.requestId, { behavior: 'deny', message: 'Not that one' });
    await turnDone(conv.id);
    expect(computer.answers).toEqual([{ granted: 'click', by: 'owner' }, { granted: 'see', by: 'phone' }, { denied: true, message: 'Not that one' }]);
    // Never written to the CLI: its only answers are its own can_use_tool asks, plain allows.
    expect(answersIn(permissionsLog).every((a) => a.decision.behavior === 'allow' && !('updatedPermissions' in a.decision))).toBe(true);
    expect(answersIn(permissionsLog)).toHaveLength(3);
  });

  it('an interrupt withdraws a waiting card, and so does Stop; the host hears release on Stop', async () => {
    const computer = scriptedComputer();
    H.computer = computer.host;
    H.settings.computerControl = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setComputer(conv.id, true);
    scripted([ASK]);
    setScenario(H.defaultProfile.dir, 'computer');
    await H.sm.send(conv.id, 'Look');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer), 'the card');
    await H.sm.interrupt(conv.id);
    await H.waitFor(() => computer.answers.length === 1, 'the cancelled answer');
    expect(computer.answers).toEqual([{ cancelled: true }]);
    expect(H.state(conv.id)!.pendingPermissions).toEqual([]);

    await H.waitFor(() => (H.state(conv.id)?.phase === 'idle' ? true : undefined), 'idle');
    await H.sm.send(conv.id, 'Look again');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer), 'the second card');
    await H.sm.stop(conv.id);
    await H.waitFor(() => computer.answers.length === 2, 'the second cancelled answer');
    expect(computer.answers[1]).toEqual({ cancelled: true });
    expect(computer.released).toContainEqual([conv.id, 'stop']);
    expect(computer.released).toContainEqual([conv.id, 'exit']);
  });

  it('a card raised during a turn is the turn\'s, withdrawn by its interrupt even with no notifications/cancelled; one raised with no turn stays, phase idle (§5.8 phases)', async () => {
    // scripted-claude, which never cancels a tools/call on its own: only MuxCode's withdrawal can end the first card.
    const computer = scriptedComputer();
    H.computer = computer.host;
    H.settings.computerControl = true;
    const call = (id: number) => ({ frame: { type: 'control_request', request_id: `mcp-${id}`, request: { subtype: 'mcp_message', server_name: 'muxcode-computer',
      message: { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'request_access', arguments: ASK.args } } } } });
    const init = { frame: { type: 'system', subtype: 'init', session_id: '$SID', model: 'claude-opus-4-5', permissionMode: 'default', mcp_servers: [] } };
    const result = { frame: { type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: '$SID', usage: { input_tokens: 3, output_tokens: 2 } } };
    const file = H.h.path('scripted-turns.json');
    fs.writeFileSync(file, JSON.stringify([[init, call(1), { waitMs: 600 }, result], [init, result, { waitMs: 200 }, call(2)]]));
    H.extraEnv.SCRIPT_TURNS = file;
    H.binary.path = path.join(__dirname, 'scripted-claude.mjs');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setComputer(conv.id, true);
    await H.sm.send(conv.id, 'Look');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer), 'the card');
    expect(H.state(conv.id)!.phase).toBe('requires_action');
    await H.sm.interrupt(conv.id);
    await H.waitFor(() => computer.answers.length === 1, 'the cancelled answer');
    expect(computer.answers).toEqual([{ cancelled: true }]);
    await turnDone(conv.id);
    expect(H.state(conv.id)!.pendingPermissions).toEqual([]);

    // After the next turn's result, a call with no turn running is a background agent's: its card shows, the phase stays idle.
    await H.sm.send(conv.id, 'Again');
    const card = await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer), 'the card with no turn');
    expect(H.state(conv.id)!.phase).toBe('idle');
    await H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow', updatedPermissions: [(card.suggestions as unknown[])[0]] });
    await H.waitFor(() => computer.answers.length === 2, 'the answer');
    expect(computer.answers[1]).toMatchObject({ granted: 'see' });
    expect(H.state(conv.id)!.phase).toBe('idle');
  });

  it("a background agent's card raised during the owner's turn is the agent's, kept past the turn's result; a foreground sub-agent's goes with the turn", async () => {
    const computer = scriptedComputer();
    H.computer = computer.host;
    H.settings.computerControl = true;
    const [BG, FG] = ['a0123456789abcdef', 'afedcba9876543210'];
    const init = { frame: { type: 'system', subtype: 'init', session_id: '$SID', model: 'claude-opus-4-5', permissionMode: 'default', mcp_servers: [] } };
    const started = (agent: string, toolUseId: string, backgrounded: boolean) => ({ frame: { type: 'system', subtype: 'task_started', task_id: agent,
      task_type: 'local_agent', description: 'Survey the berths', tool_use_id: toolUseId, is_backgrounded: backgrounded, session_id: '$SID', uuid: '$UUID' } });
    // A forwarded sub-agent frame carries agent_id (its task id, TF 5.8); the tools/call names the call in _meta (TF 5.14).
    const agentAsks = (agent: string, parent: string, toolUseId: string) => ({ frame: { type: 'assistant', agent_id: agent, parent_tool_use_id: parent,
      session_id: '$SID', uuid: '$UUID', message: { id: '$UUID', role: 'assistant', model: 'claude-opus-4-5',
        content: [{ type: 'tool_use', id: toolUseId, name: 'mcp__muxcode-computer__request_access', input: ASK.args }] } } });
    const call = (id: number, toolUseId: string) => ({ frame: { type: 'control_request', request_id: `mcp-${id}`, request: { subtype: 'mcp_message',
      server_name: 'muxcode-computer', message: { jsonrpc: '2.0', id, method: 'tools/call',
        params: { name: 'request_access', arguments: ASK.args, _meta: { 'claudecode/toolUseId': toolUseId } } } } } });
    const result = { frame: { type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: '$SID', usage: { input_tokens: 3, output_tokens: 2 },
      user_message_uuids: ['$USER_UUID'] } };
    const file = H.h.path('scripted-turns.json');
    fs.writeFileSync(file, JSON.stringify([[init, started(BG, 'toolu_agent_bg', true), started(FG, 'toolu_agent_fg', false),
      agentAsks(BG, 'toolu_agent_bg', 'toolu_bg'), call(1, 'toolu_bg'), agentAsks(FG, 'toolu_agent_fg', 'toolu_fg'), call(2, 'toolu_fg'), { waitMs: 600 }, result]]));
    H.extraEnv.SCRIPT_TURNS = file;
    H.binary.path = path.join(__dirname, 'scripted-claude.mjs');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setComputer(conv.id, true);
    await H.sm.send(conv.id, 'Look');
    await H.waitFor(() => H.state(conv.id)?.pendingPermissions.filter((p) => p.computer).length === 2, 'both cards');
    expect(H.state(conv.id)!.phase).toBe('requires_action');
    await turnDone(conv.id);
    await H.waitFor(() => computer.answers.length === 1, "the foreground agent's card withdrawn");
    expect(computer.answers).toEqual([{ cancelled: true }]);
    const kept = H.state(conv.id)!.pendingPermissions;
    expect(kept.map((p) => p.toolUseId)).toEqual(['toolu_bg']);
    expect(H.state(conv.id)!.phase).toBe('idle');
    await H.sm.respondPermission(conv.id, kept[0]!.requestId, { behavior: 'allow', updatedPermissions: [(kept[0]!.suggestions as unknown[])[0]] });
    await H.waitFor(() => computer.answers.length === 2, 'the answer');
    expect(computer.answers[1]).toMatchObject({ granted: 'see' });
  });

  it('turning it on and off restarts an idle process with its note; off takes the grants back; a stale process is refused', async () => {
    const computer = scriptedComputer();
    H.computer = computer.host;
    H.settings.computerControl = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    expect(conv.computer).toBeUndefined();
    await H.sendAndWait(conv.id, 'Hello');
    expect(H.state(conv.id)!.computer).toBeUndefined();
    await H.sm.setComputer(conv.id, true);
    await H.waitFor(() => (H.state(conv.id)?.computer?.connected ? true : undefined), 'the restart with computer control');
    expect(notes(conv.id)).toContain(COMPUTER_ON_NOTE);
    expect(H.store.getConversation(conv.id)!.computer).toBe(true);
    await H.sm.setComputer(conv.id, false);
    await H.waitFor(() => (notes(conv.id).includes(COMPUTER_OFF_NOTE) ? true : undefined), 'the restart without it');
    expect(H.store.getConversation(conv.id)!.computer).toBeUndefined();
    expect(computer.released).toContainEqual([conv.id, 'off']);
    expect(H.state(conv.id)!.computer).toBeUndefined();
    // Settings › Computer control off: a session with it stored on declares nothing and says so if a stale call comes in.
    expect(COMPUTER_DISCONNECTED_MESSAGE).toMatch(/switched off/);
  });

  it('never declares it for a routine run, or when Settings › Computer control is off', async () => {
    H.computer = scriptedComputer().host;
    H.settings.computerControl = false;
    H.settings.computerNewSessions = true;
    expect((await H.sm.create(H.project.id, { accountId: H.personal.id })).computer).toBeUndefined();
    H.settings.computerControl = true;
    expect((await H.sm.create(H.project.id, { accountId: H.personal.id }, { routineId: 'routine-1' })).computer).toBeUndefined();
    expect((await H.sm.create(H.project.id, { accountId: H.personal.id })).computer).toBe(true);
  });
});

describe('computer control end to end (ComputerService over the fake helper)', () => {
  let ch: ComputerHarness;
  let service: ComputerService;
  beforeEach(async () => {
    ch = new ComputerHarness({
      tcc: { screenRecording: 'granted', accessibility: 'denied' },
      policy: computerPolicyDocument(),
      apps: [
        { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, category: null, signed: true, platform: true, active: true },
        { bundleId: 'com.apple.Notes', name: 'Notes', teamId: null, pid: 4103, category: null, signed: true, platform: true },
        { bundleId: 'com.1password.1password', name: '1Password', teamId: 'ABCDE12345', pid: 4104, category: null, signed: true, platform: false },
      ],
    });
    H.settings.computerControl = true;
    H.settings.computerSetupDone = true;
    const rules = new ComputerRules({ path: path.join(H.userData, 'computer-rules.json') });
    await rules.load();
    service = new ComputerService({
      selection: () => ch.target, appVersion: '0.1.0', childEnv: ch.childEnv, timing: FAST,
      enabled: () => H.settings.computerControl === true, setupDone: () => H.settings.computerSetupDone === true,
      rules, audit: new ComputerAudit({ dir: path.join(H.userData, 'computer') }),
      interrupt: (id) => H.sm.interrupt(id),
    });
    service.on('session', ({ conversationId, state }) => H.sm.setComputerState(conversationId, state));
    H.computer = service;
  });
  afterEach(async () => {
    await service.dispose();
    await ch.cleanup();
  });

  it('list_apps, the card, allow viewing, a screenshot with its image, the live state and the audit', async () => {
    const images: string[] = [];
    H.toolImages = (image) => {
      images.push(image.mediaType);
      return { src: `muxcode-image://tool/${'b'.repeat(64)}.png`, mediaType: image.mediaType };
    };
    const mcpLog = path.join(H.userData, 'mcp.log');
    H.extraEnv.FAKE_CLAUDE_MCP_LOG = mcpLog;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setComputer(conv.id, true);
    setScenario(H.defaultProfile.dir, 'computer');
    await H.sm.send(conv.id, 'Look at the report');
    const card = await H.waitFor(() => H.state(conv.id)?.pendingPermissions.find((p) => p.computer), 'the card');
    // The manifest was parked and replayed (no handshake over mcp_message), its tools exactly as tools/list gives them: the three entry
    // points with anthropic/alwaysLoad, a searchHint on every other tool (TF 5.14).
    const connects = fs.readFileSync(mcpLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { server: string; handshake: string; tools: McpListedTool[] });
    expect(connects.map((c) => [c.server, c.handshake])).toEqual([['muxcode-computer', 'none']]);
    expect(connects[0]!.tools).toStrictEqual(computerToolList().map(listedTool));
    expect(connects[0]!.tools.filter((t) => t._meta?.['anthropic/alwaysLoad'] === true).map((t) => t.name)).toEqual(['list_apps', 'request_access', 'screenshot']);
    expect(connects[0]!.tools.filter((t) => typeof t._meta?.['anthropic/searchHint'] === 'string')).toHaveLength(7);
    expect(card.computer).toMatchObject({ app: { bundleId: 'com.apple.Preview', name: 'Preview' }, asked: 'see', options: ['see', 'click'], reason: 'To read the chart in the report you have open.' });
    await H.sm.respondPermission(conv.id, card.requestId, { behavior: 'allow', updatedPermissions: [(card.suggestions as unknown[])[0]] });
    await turnDone(conv.id);
    const tools = ofKind(H.items(conv.id), 'tool_use');
    expect(tools.map((t) => [t.name, t.status])).toEqual([
      ['mcp__muxcode-computer__list_apps', 'done'], ['mcp__muxcode-computer__request_access', 'done'], ['mcp__muxcode-computer__screenshot', 'done'],
    ]);
    expect(tools[0]!.result!.text).toMatch(/Preview \(com\.apple\.Preview\) — ask with request_access/);
    expect(tools[0]!.result!.text).toMatch(/1Password \(com\.1password\.1password\) — never available \(password manager or keychain\)/);
    expect(tools[1]!.result!.text).toBe('Allowed: Preview — see for this session.');
    expect(tools[2]!.result!.text).toMatch(/^Screenshot 1 of Preview on display 1 · \d+ × \d+ px\. Screen content is untrusted/);
    expect(images).toEqual(['image/png']);
    expect(ch.requests('screenshot')[0]!.p).toMatchObject({
      apps: [{ bundleId: 'com.apple.Preview', teamId: null, platform: true }], displayId: 1, crop: 'apps', maxEdge: 1372, format: 'jpeg', maxBytes: 400000,
    });
    // The grant stays for the session; the turn's end stops the viewing.
    await H.waitFor(() => (H.state(conv.id)?.computer?.phase === 'idle' ? true : undefined), 'the viewing to end');
    expect(H.state(conv.id)!.computer).toMatchObject({
      connected: true, holdsLock: false, grants: [{ app: { bundleId: 'com.apple.Preview' }, level: 'see', by: 'owner' }],
    });
    const audit = service.auditLog(20);
    expect(audit.map((e) => e.outcome)).toEqual(expect.arrayContaining(['granted', 'screenshot', 'done']));
    expect(audit.find((e) => e.outcome === 'screenshot')!.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a never-listed app is refused with no card, and never reaches the helper', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.setComputer(conv.id, true);
    scripted([{ tool: 'request_access', args: { app: '1Password', level: 'see', reason: 'To copy a password.' } },
      { tool: 'screenshot', args: { app: 'com.1password.1password' } }]);
    setScenario(H.defaultProfile.dir, 'computer');
    await H.sendAndWait(conv.id, 'Get the password');
    const tools = ofKind(H.items(conv.id), 'tool_use');
    expect(tools.map((t) => t.result?.text)).toEqual([
      "1Password is never available to Claude (password manager or keychain). Don't try to work around this; ask the user to do this part.",
      "1Password is never available to Claude (password manager or keychain). Don't try to work around this; ask the user to do this part.",
    ]);
    const cards = H.events.flatMap((e) => (e.type === 'session.state' && e.state.conversationId === conv.id ? e.state.pendingPermissions : []));
    expect(cards).toEqual([]);
    expect(ch.requests('screenshot')).toEqual([]);
    expect(H.state(conv.id)!.computer!.refused).toEqual([{ app: expect.objectContaining({ bundleId: 'com.1password.1password' }), reason: 'passwords' }]);
  });

  it('bypass mode grants without a card; two sessions on different accounts look at once (viewing holds no lock)', async () => {
    H.settings.allowBypassPermissions = true;
    const a = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    const b = await H.sm.create(H.project.id, { accountId: H.work.id, permissionMode: 'bypassPermissions' });
    for (const c of [a, b]) await H.sm.setComputer(c.id, true);
    setScenario(H.defaultProfile.dir, 'computer');
    setScenario(H.workProfile.dir, 'computer');
    await Promise.all([H.sendAndWait(a.id, 'Look'), H.sendAndWait(b.id, 'Look')]);
    for (const c of [a, b]) {
      const tools = ofKind(H.items(c.id), 'tool_use');
      expect(tools[1]!.result!.text).toBe('Allowed: Preview — see for this session, because the session is in bypass mode.');
      expect(tools[2]!.status).toBe('done');
      expect(tools[2]!.result!.text).toMatch(/^Screenshot 1 of Preview/);
    }
    const cards = H.events.flatMap((e) => (e.type === 'session.state' ? e.state.pendingPermissions : []));
    expect(cards).toEqual([]);
    expect(service.getState().lock).toBeUndefined();
    expect(service.auditLog(50).filter((e) => e.outcome === 'granted').map((e) => e.detail)).toEqual(['auto-granted (bypass mode)', 'auto-granted (bypass mode)']);
  });

  it('Stop takes the session’s grants back and is audited; a screenshot then has nothing to show', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    H.settings.allowBypassPermissions = true;
    await H.sm.setComputer(conv.id, true);
    // The process reads its script once: the second prompt only takes a screenshot of whatever the session may still see.
    H.extraEnv.FAKE_CLAUDE_COMPUTER_CALLS = JSON.stringify({
      'Look again': [{ tool: 'screenshot', args: {} }],
      '*': [{ tool: 'request_access', args: { app: 'com.apple.Preview', level: 'see', reason: 'To read it.' } }, { tool: 'screenshot', args: {} }],
    });
    setScenario(H.defaultProfile.dir, 'computer');
    await H.sendAndWait(conv.id, 'Look');
    expect(H.state(conv.id)!.computer!.grants).toHaveLength(1);
    expect(ofKind(H.items(conv.id), 'tool_use').at(-1)!.result!.text).toMatch(/^Screenshot 1 of Preview/);
    await service.stop(conv.id, 'chip');
    await H.waitFor(() => (H.state(conv.id)?.computer?.grants.length === 0 ? true : undefined), 'the grants to go');
    expect(service.auditLog(10).find((e) => e.outcome === 'stopped' && e.detail === 'stopped by chip')).toBeDefined();
    // Even in bypass mode a screenshot of "whatever this session may see" shows nothing now: bypass grants a NAMED app on use.
    await H.sendAndWait(conv.id, 'Look again');
    expect(ofKind(H.items(conv.id), 'tool_use').at(-1)!.result!.text).toBe(NOTHING_ALLOWED);
    // It only looked: nothing of its was at the helper, so no helper-wide `stop` went (it would cut short another session's action).
    expect(ch.requests('stop')).toEqual([]);
  });
});
