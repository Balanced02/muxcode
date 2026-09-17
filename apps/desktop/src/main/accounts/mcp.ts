// MCP servers per account (docs/ARCHITECTURE.md §5.14, DESIGN §4 AccountRow MCP chip, §5 MCP indicator). Read-only.
// Returns names, source and status only: never env, headers, args, commands or URLs (they can contain secrets).

import path from 'node:path';
import type { McpServerInfo, McpServerSource, McpServerStatus } from '@shared/models';
import { loadGlobalConfig, mcpServerKeys, parseGlobalConfig, readTextOrNull } from './globalConfig';

export interface McpListOptions {
  configDir: string | null;
  home: string;
  cwd?: string;                                          // adds local (projects[<cwd>]) and project (.mcp.json) servers
  readFile?: (p: string) => Promise<string | null>;      // null when missing
}

const MCP_STATUSES: ReadonlySet<string> = new Set<McpServerStatus>(['connected', 'failed', 'needs-auth', 'pending', 'disabled']);

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** `projects[<cwd>]` of a global config; the key is tried as given and without a trailing slash. */
function projectEntry(config: Record<string, unknown> | undefined, cwd: string): Record<string, unknown> | undefined {
  const projects = config?.projects;
  if (!isObject(projects)) return undefined;
  const trimmed = cwd.length > 1 ? cwd.replace(/\/+$/, '') : cwd;
  for (const key of [cwd, trimmed]) {
    if (Object.prototype.hasOwnProperty.call(projects, key) && isObject(projects[key])) return projects[key] as Record<string, unknown>;
  }
  return undefined;
}

/**
 * - `user`: keys of `mcpServers` in the profile's global config (TF 1.1: legacy `<dir>/.config.json` wins when present, with
 *   `<dir>` = configDir ?? `<home>/.claude`; else `<home>/.claude.json` for the default profile, `<configDir>/.claude.json` otherwise)
 * - `local`: keys of `projects[<cwd>].mcpServers` in the same file
 * - `project`: keys of `mcpServers` in `<cwd>/.mcp.json`
 * Deduped by name (local > project > user), sorted by name. No status (unknown until a session reports it).
 */
export async function listMcpServers(o: McpListOptions): Promise<McpServerInfo[]> {
  const readFile = o.readFile ?? readTextOrNull;
  const byName = new Map<string, McpServerSource>();
  const add = (names: string[], source: McpServerSource) => {
    for (const name of names) if (!byName.has(name)) byName.set(name, source);
  };
  const { config } = await loadGlobalConfig(o.configDir, o.home, async (p) => {
    try {
      return await readFile(p);
    } catch {
      return null;
    }
  });
  if (o.cwd) {
    add(mcpServerKeys(projectEntry(config, o.cwd)?.mcpServers), 'local');
    let projectText: string | null = null;
    try {
      projectText = await readFile(path.join(o.cwd, '.mcp.json'));
    } catch {
      projectText = null;
    }
    add(mcpServerKeys(parseGlobalConfig(projectText)?.mcpServers), 'project');
  }
  add(mcpServerKeys(config?.mcpServers), 'user');
  return [...byName.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, source]) => ({ name, source }));
}

/**
 * Merges live status from `system/init.mcp_servers` ([{name, status}], TF 5.3) into a list: known names get `status`; names only
 * present live are appended with source 'plugin' for `plugin:` prefixes, 'claude.ai' for `claude.ai ` prefixes, else 'unknown'.
 * Unknown status strings are dropped. Tolerates a non-array input.
 */
export function mergeLiveMcpStatus(servers: McpServerInfo[], initMcpServers: unknown): McpServerInfo[] {
  const out: McpServerInfo[] = (Array.isArray(servers) ? servers : []).map((s) => ({ ...s }));
  if (!Array.isArray(initMcpServers)) return out;
  const index = new Map<string, McpServerInfo>();
  for (const s of out) if (!index.has(s.name)) index.set(s.name, s);
  for (const entry of initMcpServers) {
    if (!isObject(entry) || typeof entry.name !== 'string' || entry.name === '') continue;
    const status = typeof entry.status === 'string' && MCP_STATUSES.has(entry.status) ? (entry.status as McpServerStatus) : undefined;
    let target = index.get(entry.name);
    if (!target) {
      const source: McpServerSource = entry.name.startsWith('plugin:') ? 'plugin' : entry.name.startsWith('claude.ai ') ? 'claude.ai' : 'unknown';
      target = { name: entry.name, source };
      out.push(target);
      index.set(entry.name, target);
    }
    if (status !== undefined) target.status = status;
    else delete target.status;
  }
  return out;
}
