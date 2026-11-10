// Text for the account switcher's info footer and scope hint (DESIGN §6.2): what stays, what changes, and why a row can't be picked.
// Pure so the copy can be tested without rendering.

import type { Account } from '@shared/models';
import { signInEndInfo } from '@shared/accounts';
import { GROK_NO_DEFAULT, GROK_SESSIONS_UNAVAILABLE, PROVIDER_CAPS, providerOf } from '@shared/providers';
import type { SwitchScope, SwitcherRow } from '../../state/switcherStore';

export type SwitcherActionId = 'connect' | 'connectGrok' | 'connectCopilot' | 'connectCodex' | 'rename' | 'projectDefault';

export interface SwitcherInfo {
  title: string;
  detail: string;
  tone: 'neutral' | 'warning';
}

export interface SwitcherInfoContext {
  scope: SwitchScope;
  projectName?: string;
  /** Alias the rename action targets. */
  renameAlias?: string;
  /** Epoch ms for the sign-in end's wording (default Date.now()). */
  now?: number;
}

const list = (names: string[]) => names.join(', ');
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * "claude-ops's sign-in ends Dec 6–9: reconnect it in Accounts before then." once the CLI's date for it is 10 days away or has passed
 * (signInEndInfo's warning, DESIGN §6.2, TF 1.6), else ''.
 */
function signInEndNote(a: Account, now = Date.now()): string {
  const end = signInEndInfo(a, now);
  if (end?.tone !== 'warning') return '';
  return `${a.alias}'s ${lowerFirst(end.label)}: reconnect it in Accounts ${a.signInEndsAt! <= now ? 'first' : 'before then'}.`;
}

export function accountInfo(row: SwitcherRow, c: SwitcherInfoContext): SwitcherInfo {
  const alias = row.account.alias;
  const project = c.projectName ?? 'this project';
  const mcp = (row.account.mcpServers ?? []).map((s) => s.name);
  const mcpLine = mcp.length ? `${alias} connects its own MCP servers (${list(mcp)}).` : `${alias} has no MCP servers configured.`;

  // A Grok row's own reasons (§6.22): neither is a project's allowed-accounts setting, so neither gets that advice.
  if (!row.isCurrent && !row.selectable && row.disabledReason === GROK_NO_DEFAULT) {
    const detail = c.scope === 'project' ? `Pick a Claude account as the default for ${project}.` : 'Pick a Claude account for new sessions.';
    return { title: GROK_NO_DEFAULT, detail, tone: 'warning' };
  }
  if (!row.isCurrent && !row.selectable && row.disabledReason === GROK_SESSIONS_UNAVAILABLE) {
    return { title: GROK_SESSIONS_UNAVAILABLE, detail: 'Install it with npm i -g @xai-official/grok, or pick a grok in Settings › Grok Build.', tone: 'warning' };
  }

  if (c.scope === 'session') {
    if (row.isCurrent) {
      return { title: `${alias} already runs this session`, detail: 'Pick another account to continue this session with it.', tone: 'neutral' };
    }
    if (row.availability.kind === 'disconnected') {
      return { title: `${alias} needs to be connected again`, detail: `Reconnect it from Accounts before continuing this session with it. You can still make it a default for later.`, tone: 'warning' };
    }
    if (row.availability.kind === 'limited') {
      return { title: `${alias} isn't available for new requests`, detail: `${row.availability.label}. Pick another account, or set ${alias} as a default for later.`, tone: 'warning' };
    }
    if (!row.selectable) {
      return { title: row.disabledReason ?? `${alias} can't run this session`, detail: `Change the allowed accounts in the settings of ${project}.`, tone: 'warning' };
    }
    // A sign-in the CLI dates to end soon (TF 1.6) is said first; the row stays a choice (needs_signin is the only refusal).
    const ending = signInEndNote(row.account, c.now);
    if (row.summaryOnly) {
      // A pair involving Grok (ARCHITECTURE §2e): no full history, so the handoff screen opens on the summary.
      const engine = PROVIDER_CAPS[providerOf(row.account)].name;
      return {
        title: `Continue this session on ${alias} with a summary`,
        detail: `${ending ? `${ending} ` : ''}${alias} runs ${engine} and can't take the whole conversation: it continues from a summary or a clean start. Repository, branch, files and local transcript stay here.`,
        tone: ending ? 'warning' : 'neutral',
      };
    }
    return {
      title: `Use ${alias} for this session only`,
      detail: `${ending ? `${ending} ` : ''}Repository, branch, files and local transcript stay here. ${mcpLine} Other sessions in ${project} keep the account they already use.`,
      tone: ending ? 'warning' : 'neutral',
    };
  }
  if (c.scope === 'project') {
    if (row.isCurrent) {
      return { title: `${alias} is already the default for ${project}`, detail: `New sessions in ${project} start on ${alias}.`, tone: 'neutral' };
    }
    if (!row.selectable) {
      return { title: row.disabledReason ?? `${alias} can't be the default for ${project}`, detail: `Change the allowed accounts in the settings of ${project}.`, tone: 'warning' };
    }
    const later = row.availability.kind === 'limited' || row.availability.kind === 'disconnected' ? ` ${alias} is ${lowerFirst(row.availability.label)} right now.` : '';
    const ending = signInEndNote(row.account, c.now);
    return {
      title: `Make ${alias} the default for ${project}`,
      detail: `New sessions in ${project} start on ${alias}. Existing sessions keep the account they already use. ${mcpLine}${later}${ending ? ` ${ending}` : ''}`,
      tone: later || ending ? 'warning' : 'neutral',
    };
  }
  if (row.isCurrent) {
    return { title: `${alias} is already the default for new sessions`, detail: 'Projects with their own default account keep it.', tone: 'neutral' };
  }
  if (!row.selectable) {
    return { title: row.disabledReason ?? `${alias} can't be the default for new sessions`, detail: 'Pick another account for new sessions.', tone: 'warning' };
  }
  const later = row.availability.kind === 'limited' || row.availability.kind === 'disconnected' ? ` ${alias} is ${lowerFirst(row.availability.label)} right now.` : '';
  const ending = signInEndNote(row.account, c.now);
  return {
    title: `Use ${alias} for all new sessions`,
    detail: `New sessions start on ${alias} unless their project has its own default. Existing sessions keep their account.${later}${ending ? ` ${ending}` : ''}`,
    tone: later || ending ? 'warning' : 'neutral',
  };
}

export function actionInfo(action: SwitcherActionId, c: SwitcherInfoContext): SwitcherInfo {
  switch (action) {
    case 'connect':
      return {
        title: 'Connect another Claude account',
        detail: 'Sign in with Claude in your browser. The account gets its own Claude Code config dir; credentials stay in the macOS Keychain.',
        tone: 'neutral',
      };
    case 'connectGrok':
      return {
        title: 'Connect a Grok account',
        detail: 'Confirm a device code at xAI; MuxCode runs grok login in a Grok home of its own. Grok keeps the sign-in there, in a file MuxCode never opens.',
        tone: 'neutral',
      };
    case 'connectCopilot':
      return {
        title: 'Connect a Copilot account',
        detail: 'Confirm a device code on GitHub; MuxCode runs copilot login in a Copilot home of its own.',
        tone: 'neutral',
      };
    case 'connectCodex':
      return {
        title: 'Connect a Codex account',
        detail: 'Sign in with ChatGPT in your browser, or with a device code. Codex keeps the sign-in in a Codex home of its own, in a file MuxCode never opens.',
        tone: 'neutral',
      };
    case 'rename':
      return {
        title: `Rename ${c.renameAlias ?? 'an account'}`,
        detail: 'The alias names the account everywhere in MuxCode. Lowercase letters, digits and dashes.',
        tone: 'neutral',
      };
    case 'projectDefault':
      return {
        title: `Set the default account for ${c.projectName ?? 'this project'}`,
        detail: 'Switches "Apply to" to Project default. New sessions in the project start on the account you pick.',
        tone: 'neutral',
      };
  }
}

/** Right side of the "Apply to" bar: "3 other sessions keep their own". */
export function scopeHint(scope: SwitchScope, o: { sessionsInProject: number; projectName?: string; totalSessions: number }): string {
  const sessions = (n: number) => `${n} ${n === 1 ? 'session keeps' : 'sessions keep'}`;
  if (scope === 'session') {
    const others = Math.max(0, o.sessionsInProject - 1);
    if (others === 0) return o.projectName ? `No other sessions in ${o.projectName}` : 'Only this session changes';
    return `${others} other ${others === 1 ? 'session keeps' : 'sessions keep'} their own`;
  }
  if (scope === 'project') return o.sessionsInProject ? `${sessions(o.sessionsInProject)} their own` : 'Applies to new sessions';
  return o.totalSessions ? `${sessions(o.totalSessions)} their own` : 'Applies to new sessions';
}
