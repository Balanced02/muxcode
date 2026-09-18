// Placeholder transcripts and sessions for the phone's unit tests.
//
// Names follow DESIGN §0: the projects are Harbor and Tempo, the accounts `claude` and `claude-work`, and every path is under
// `/Users/alex`. Nothing here is real, and nothing here may become real (CLAUDE.md: this is a public repo).

import type { ChatItem, ToolResultView } from '@shared/chat';
import type { Account, Conversation, LiveSessionState, Project, SessionSummary } from '@shared/models';

let seq = 0;
const nextId = () => `i${++seq}`;

export function resetIds(): void {
  seq = 0;
}

export function user(text: string, o: Partial<Extract<ChatItem, { kind: 'user' }>> = {}): ChatItem {
  return { kind: 'user', id: nextId(), text, ts: 1_000, segmentIndex: 0, ...o };
}

export function assistant(text: string, o: Partial<Extract<ChatItem, { kind: 'assistant_text' }>> = {}): ChatItem {
  return { kind: 'assistant_text', id: nextId(), text, ts: 1_100, segmentIndex: 0, ...o };
}

export function thinking(text: string, o: Partial<Extract<ChatItem, { kind: 'thinking' }>> = {}): ChatItem {
  return { kind: 'thinking', id: nextId(), text, ts: 1_050, segmentIndex: 0, ...o };
}

export function tool(
  name: string,
  input: unknown,
  o: Partial<Extract<ChatItem, { kind: 'tool_use' }>> = {},
): Extract<ChatItem, { kind: 'tool_use' }> {
  const id = nextId();
  return { kind: 'tool_use', id, toolUseId: `t_${id}`, name, input, status: 'done', ts: 1_200, segmentIndex: 0, ...o };
}

export function result(text: string, o: Partial<ToolResultView> = {}): ToolResultView {
  return { text, isError: false, ...o };
}

export function turnResult(o: Partial<Extract<ChatItem, { kind: 'turn_result' }>> = {}): ChatItem {
  return { kind: 'turn_result', id: nextId(), isError: false, durationMs: 41_000, ts: 1_500, segmentIndex: 0, ...o };
}

export function note(text: string, level: 'info' | 'warn' | 'error' = 'info'): ChatItem {
  return { kind: 'system_note', id: nextId(), level, text, ts: 1_300, segmentIndex: 0 };
}

export function limit(accountId = 'acc-work'): ChatItem {
  return {
    kind: 'limit',
    id: nextId(),
    ts: 1_400,
    segmentIndex: 0,
    block: { accountId, kind: 'five_hour', scope: 'account', resetsAt: 1_800_000, observedAt: 1_400 },
  };
}

export const HARBOR: Project = { id: 'p-harbor', path: '/Users/alex/Projects/harbor', name: 'Harbor', addedAt: 0 };
export const TEMPO: Project = { id: 'p-tempo', path: '/Users/alex/Projects/tempo', name: 'Tempo', addedAt: 0 };

export const CLAUDE: Account = account('acc-default', 'claude', '#D97757');
export const CLAUDE_WORK: Account = account('acc-work', 'claude-work', '#8C7AE6');

function account(id: string, alias: string, color: string): Account {
  return {
    id,
    alias,
    color,
    configDir: alias === 'claude' ? null : `/Users/alex/.${alias}`,
    origins: [],
    appOwned: false,
    identity: {},
    kind: 'personal',
    status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    tierWeight: 1,
    addedAt: 0,
    monogram: alias === 'claude' ? 'CL' : 'CW',
  };
}

export function conversation(id: string, title: string, projectId = HARBOR.id, updatedAt = 10_000): Conversation {
  return {
    id,
    projectId,
    title,
    cwd: projectId === HARBOR.id ? HARBOR.path : TEMPO.path,
    createdAt: 0,
    updatedAt,
    permissionMode: 'default',
    segments: [],
    origin: 'app',
  };
}

export function live(conversationId: string, o: Partial<LiveSessionState> = {}): LiveSessionState {
  return {
    conversationId,
    phase: 'idle',
    mode: 'chat',
    accountId: CLAUDE_WORK.id,
    permissionMode: 'default',
    pendingPermissions: [],
    ...o,
  };
}

export function summary(o: Partial<SessionSummary> & { conversation: Conversation }): SessionSummary {
  return { status: 'idle', accountId: CLAUDE_WORK.id, ...o };
}
