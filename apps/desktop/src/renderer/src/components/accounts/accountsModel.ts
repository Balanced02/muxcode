// Pure rules for the Accounts page (DESIGN §6.7): header counts, status badge tone, disconnect wording (an imported profile is only
// removed from MuxCode and never logged out; an app-created one can also be logged out and deleted after a typed confirmation,
// ARCHITECTURE §0 rule 4) and alias validation for inline rename. A Grok account (§2e) has a home, not a profile: its own wording, no
// plaintext-credentials badge (its sign-in is the home's auth.json, TF 10.3) and no MCP servers listed.

import type { Account, AccountAvailability, AccountUsageState } from '@shared/models';
import { ALIAS_RE, accountAvailability } from '@shared/accounts';
import { PROVIDER_CAPS, runsOnDriver, providerOf } from '@shared/providers';
import type { Tone } from '../ui/Badge';

export function statusTone(kind: AccountAvailability): Tone {
  switch (kind) {
    case 'available':
    case 'current':
      return 'success';
    case 'limited':
    case 'near_limit':
    case 'disconnected':
    case 'overridden':
      return 'warning';
  }
}

/** Needs the user: signed out / errored, an API key override, plaintext credentials or a duplicate profile. */
export function needsAttention(a: Account, u: AccountUsageState | undefined, now?: number): boolean {
  const kind = accountAvailability(a, u, undefined, now).kind;
  return kind === 'disconnected' || kind === 'overridden' || a.status === 'plaintext_credentials' || a.status === 'duplicate';
}

/**
 * Why a profile's credentials are not (only) in the Keychain (the scanner's flagWarnings wording), or undefined when they are. Shown as
 * the "Plaintext credentials" badge title on the Accounts page.
 */
export function plaintextCredentialsNote(flags: Pick<Account['flags'], 'plaintextCredentials' | 'keychainItem'>, provider?: 'grok' | 'copilot' | 'codex'): string | undefined {
  if (!flags.plaintextCredentials || runsOnDriver(provider)) return undefined;
  return flags.keychainItem
    ? 'A stale plaintext .credentials.json is left next to the Keychain login'
    : 'Credentials are stored in plaintext (.credentials.json); sign in again to move them to the Keychain';
}

/**
 * The Accounts footer: it only says "stored in the macOS Keychain" when no profile keeps its login in a plaintext file instead. With a
 * Grok or Codex account it also says where that CLI keeps its sign-in (each home's auth.json, TF 10.3, 13.2).
 */
export function credentialsFooterText(accounts: readonly Pick<Account, 'flags' | 'provider'>[]): string {
  const claude = accounts.filter((a) => providerOf(a) === 'claude');
  const plaintext = claude.some((a) => a.flags.plaintextCredentials && !a.flags.keychainItem);
  const text = plaintext
    ? 'Some profiles keep their credentials in a plaintext .credentials.json file; sign in again to move them to the macOS Keychain. MuxCode never reads or displays tokens.'
    : 'Credentials are stored in the macOS Keychain by Claude Code. MuxCode never reads or displays tokens.';
  const homes = (['grok', 'codex'] as const).filter((p) => accounts.some((a) => providerOf(a) === p)).map((p) => PROVIDER_CAPS[p].name);
  return homes.length > 0 ? `${text} ${homes.join(' and ')} keep${homes.length === 1 ? 's' : ''} each account's sign-in in its home's auth.json, which MuxCode never opens.` : text;
}

/** "3 connected · 1 needs attention" (connected = not disconnected). */
export function accountsHeaderLine(accounts: Account[], usage: Record<string, AccountUsageState>, now?: number): string {
  if (accounts.length === 0) return 'No accounts connected';
  const connected = accounts.filter((a) => accountAvailability(a, usage[a.id], undefined, now).kind !== 'disconnected').length;
  const attention = accounts.filter((a) => needsAttention(a, usage[a.id], now)).length;
  return attention > 0 ? `${connected} connected · ${attention} needs attention` : `${connected} connected`;
}

export type DisconnectAction = 'forget' | 'logout_delete';

export interface DisconnectOption {
  action: DisconnectAction;
  label: string;
  detail: string;
  destructive: boolean;
}

/**
 * What "Disconnect" offers for an account. Imported profiles (default, shell alias, discovered dir) are never logged out or deleted:
 * only "Remove from MuxCode". App-created profiles also get "Log out and delete".
 */
export function disconnectOptions(a: Pick<Account, 'appOwned' | 'alias' | 'configDir' | 'provider'>): DisconnectOption[] {
  const grok = providerOf(a) === 'grok';
  const codex = providerOf(a) === 'codex';
  const forget: DisconnectOption = {
    action: 'forget',
    label: 'Remove from MuxCode',
    detail: a.appOwned
      ? `MuxCode stops using ${a.alias}. It stays signed in and its folder stays on disk.`
      : grok
        ? `MuxCode stops using ${a.alias}. The Grok home stays signed in for grok in your terminal.`
        : codex
          ? `MuxCode stops using ${a.alias}. The Codex home stays signed in for codex in your terminal.`
          : `MuxCode stops using ${a.alias}. The profile stays signed in for Claude Code in your terminal.`,
    destructive: false,
  };
  if (!a.appOwned) return [forget];
  return [
    forget,
    {
      action: 'logout_delete',
      label: 'Log out and delete',
      detail: grok
        ? `Runs grok logout for ${a.alias} and deletes the Grok home MuxCode created for it, including its local sessions.`
        : codex
          ? `Signs ${a.alias} out and deletes the Codex home MuxCode created for it, including its local sessions.`
          : `Signs ${a.alias} out and deletes the folder MuxCode created for it, including its local transcripts.`,
      destructive: true,
    },
  ];
}

/** Why `alias` can't be used, or undefined. */
export function aliasError(alias: string, accountId: string, accounts: Pick<Account, 'id' | 'alias'>[]): string | undefined {
  if (!alias) return 'Enter an alias';
  if (!ALIAS_RE.test(alias)) return 'Use lowercase letters, digits and dashes (max 32)';
  if (accounts.some((a) => a.id !== accountId && a.alias === alias)) return `${alias} is already used`;
  return undefined;
}
