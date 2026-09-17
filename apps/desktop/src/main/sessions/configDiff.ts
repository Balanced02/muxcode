// "What changes" between two profiles (docs/ARCHITECTURE.md §5.8, TF 3.4 "Config switch": the target profile's hooks,
// permissions, CLAUDE.md, MCP servers, plugins and model default apply after a switch). Read-only; missing or unreadable files
// count as empty. Lines never carry secrets: only model/style names, hook event names, counts and MCP server names.

import { promises as fsp } from 'node:fs';
import path from 'node:path';

interface ProfileFacts {
  model?: string;
  hookEvents: string[];
  hooksJson: string;
  allowRules: string[];
  claudeMd: boolean;
  mcpServers: string[];
  policyLimits: boolean;
  enabledPlugins: number;
  outputStyle?: string;
}

const isObject = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);

async function readJson(file: string): Promise<Record<string, any> | undefined> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
    return isObject(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await fsp.stat(file)).isFile();
  } catch {
    return false;
  }
}

/** The profile's config dir on disk: <home>/.claude for the default profile. */
export function profileDir(configDir: string | null, home: string): string {
  return configDir ?? path.join(home, '.claude');
}

/** Global config (TF 1.1, §5.14): legacy `<dir>/.config.json` wins; else `<home>/.claude.json` (default) or `<configDir>/.claude.json`. */
export async function globalConfigPath(configDir: string | null, home: string): Promise<string> {
  const legacy = path.join(profileDir(configDir, home), '.config.json');
  if (await isFile(legacy)) return legacy;
  return configDir === null ? path.join(home, '.claude.json') : path.join(configDir, '.claude.json');
}

async function readFacts(configDir: string | null, home: string): Promise<ProfileFacts> {
  const dir = profileDir(configDir, home);
  const [settings, global, claudeMd, policyLimits] = await Promise.all([
    readJson(path.join(dir, 'settings.json')),
    globalConfigPath(configDir, home).then(readJson),
    isFile(path.join(dir, 'CLAUDE.md')),
    isFile(path.join(dir, 'policy-limits.json')),
  ]);
  const hooks = isObject(settings?.hooks) ? settings.hooks : {};
  const hookEvents = Object.keys(hooks).filter((k) => Array.isArray(hooks[k]) ? hooks[k].length > 0 : !!hooks[k]).sort();
  const allow = settings?.permissions?.allow;
  const plugins = isObject(settings?.enabledPlugins) ? settings.enabledPlugins : {};
  return {
    model: typeof settings?.model === 'string' && settings.model ? settings.model : undefined,
    hookEvents,
    hooksJson: JSON.stringify(hookEvents.map((k) => [k, hooks[k]])),
    allowRules: Array.isArray(allow) ? allow.filter((r): r is string => typeof r === 'string') : [],
    claudeMd,
    mcpServers: isObject(global?.mcpServers) ? Object.keys(global.mcpServers).sort() : [],
    policyLimits,
    enabledPlugins: Object.values(plugins).filter((v) => v === true).length,
    outputStyle: typeof settings?.outputStyle === 'string' && settings.outputStyle ? settings.outputStyle : undefined,
  };
}

const list = (names: string[]): string => (names.length ? names.join(', ') : 'none');
const presence = (v: boolean): string => (v ? 'present' : 'absent');
function sameSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sb = [...b].sort();
  return [...a].sort().every((v, i) => v === sb[i]);
}

/**
 * Human-readable lines for what differs when a session moves from profile `a` to profile `b` ("Label: a → b"); [] when nothing differs.
 * Covers settings.json `model`, `hooks`, `permissions.allow`, `enabledPlugins` and `outputStyle`, the profile's CLAUDE.md,
 * user MCP servers from the global config, and policy-limits.json.
 */
export async function diffProfiles(a: { configDir: string | null }, b: { configDir: string | null }, home: string): Promise<string[]> {
  const [x, y] = await Promise.all([readFacts(a.configDir, home), readFacts(b.configDir, home)]);
  const out: string[] = [];
  if (x.model !== y.model) out.push(`Model: ${x.model ?? 'default'} → ${y.model ?? 'default'}`);
  if (x.hooksJson !== y.hooksJson) {
    out.push(sameSet(x.hookEvents, y.hookEvents)
      ? `Hooks: ${list(y.hookEvents)} (different commands)`
      : `Hooks: ${list(x.hookEvents)} → ${list(y.hookEvents)}`);
  }
  if (x.allowRules.length !== y.allowRules.length) out.push(`Allowed permission rules: ${x.allowRules.length} → ${y.allowRules.length}`);
  else if (!sameSet(x.allowRules, y.allowRules)) out.push(`Allowed permission rules: ${y.allowRules.length} (different rules)`);
  if (x.claudeMd !== y.claudeMd) out.push(`CLAUDE.md: ${presence(x.claudeMd)} → ${presence(y.claudeMd)}`);
  if (!sameSet(x.mcpServers, y.mcpServers)) out.push(`MCP servers: ${list(x.mcpServers)} → ${list(y.mcpServers)}`);
  if (x.policyLimits !== y.policyLimits) out.push(`Policy limits: ${presence(x.policyLimits)} → ${presence(y.policyLimits)}`);
  if (x.enabledPlugins !== y.enabledPlugins) out.push(`Enabled plugins: ${x.enabledPlugins} → ${y.enabledPlugins}`);
  if (x.outputStyle !== y.outputStyle) out.push(`Output style: ${x.outputStyle ?? 'default'} → ${y.outputStyle ?? 'default'}`);
  return out;
}
