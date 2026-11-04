// What every `codex app-server` child MuxCode runs shares: the argv, the handshake, and what is never sent (TF 13.1, 13.4, 13.12).
// The transport is AcpProcess's NDJSON JSON-RPC; only its refusal differs, because this is not ACP. An agent request nothing handles answers
// -32601, which is also the answer to `account/chatgptAuthTokens/refresh` and `attestation/generate`: MuxCode holds no token (§0 rule 1).

import { AcpProcess, type AcpProcessOptions } from '../acp/AcpProcess';

/** The only argv a Codex child runs: stdio transport (TF 13.1). */
export const CODEX_APP_SERVER_ARGS: readonly string[] = Object.freeze(['app-server']);
export const CODEX_INITIALIZE_TIMEOUT_MS = 30_000;
export const CODEX_CLIENT_INFO = Object.freeze({ name: 'muxcode', title: 'MuxCode', version: '0.1.0' });

/** Never sent: one hands back a token, one spends the owner's reset credit, and the rest rewrite the home's config or sign-in. */
export const CODEX_REFUSED_METHODS: ReadonlySet<string> = new Set([
  'getAuthStatus', 'account/logout', 'account/rateLimitResetCredit/consume', 'config/batchWrite', 'config/value/write', 'thread/shellCommand',
  'command/exec', 'fs/writeFile', 'fs/remove', 'fs/copy', 'fs/createDirectory', 'marketplace/add', 'plugin/install',
]);
/** The sign-ins MuxCode starts: neither carries a secret. Every other variant of `account/login/start` hands one over (TF 13.4). */
export const CODEX_LOGIN_TYPES: ReadonlySet<string> = new Set(['chatgpt', 'chatgptDeviceCode']);
/** Keys that change what the model is told (TF 13.12): the Codex form of "never send a system prompt". */
export const CODEX_REFUSED_THREAD_KEYS: readonly string[] = ['baseInstructions', 'developerInstructions'];
const THREAD_OPENS: ReadonlySet<string> = new Set(['thread/start', 'thread/resume', 'thread/fork']);

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Why MuxCode refuses to send `method` with `params`, else undefined. Pure. */
export function codexRefusal(method: string, params: unknown): string | undefined {
  if (CODEX_REFUSED_METHODS.has(method)) return `${method} is never sent (TF 13.4)`;
  if (method === 'account/login/start' && !(isObject(params) && CODEX_LOGIN_TYPES.has(params.type as string))) {
    return 'account/login/start takes only the browser or device-code sign-in, which carry no secret (TF 13.4)';
  }
  if (THREAD_OPENS.has(method)) {
    const key = CODEX_REFUSED_THREAD_KEYS.find((k) => isObject(params) && k in params);
    if (key) return `${method} must not carry ${key} (TF 13.12)`;
    if (!isObject(params) || params.approvalPolicy === undefined || params.sandbox === undefined) {
      return `${method} must name its approvalPolicy and sandbox (TF 13.9)`;
    }
  }
  return undefined;
}

/** Spawns `codex app-server` with Codex's refusal. `env` comes from buildChildEnv. */
export function spawnCodex(o: Omit<AcpProcessOptions, 'args' | 'sessionMeta' | 'refusal' | 'name'>): AcpProcess {
  return AcpProcess.spawn({ ...o, args: [...CODEX_APP_SERVER_ARGS], name: 'codex', sessionMeta: 'plain', refusal: codexRefusal });
}

/** The handshake: `initialize`, then `initialized` (TF 13.1). */
export async function codexHandshake(proc: AcpProcess): Promise<void> {
  await proc.request('initialize', { clientInfo: { ...CODEX_CLIENT_INFO }, capabilities: { experimentalApi: false } }, CODEX_INITIALIZE_TIMEOUT_MS);
  proc.notify('initialized');
}
