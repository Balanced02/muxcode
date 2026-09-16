// Shell alias preview/install for an account (docs/ARCHITECTURE.md §5.14, DESIGN §6.5 "Name this account").
// Appends exactly one line, marked APP_ALIAS_MARKER, to the rc file of the user's $SHELL. Never edits or removes a line
// without the marker. The config dir is written so the shell passes the byte-identical string (TF 1.3): `$HOME/<rest>`
// when under home (no `~`, which a quoted position would not expand), else the exact absolute path; quoted when needed.
//
// Writes: install appends (O_APPEND follows a symlinked rc file and keeps its mode; a missing file is created 0644); rename replaces
// the file atomically (temp file next to the symlink-resolved target, same mode, rename over it), and only a UTF-8 file that is not
// hard-linked, so no other line changes.

import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { ShellAliasInfo } from '@shared/models';
import type { ShellAliasPreview } from '@shared/ipc';
import { ALIAS_RE } from '@shared/accounts';
import { intendedDir, parseRcContent } from './rcParser';
import { readTextOrNull } from './globalConfig';

export const APP_ALIAS_MARKER = '# added by MuxCode';

export type ShellKind = 'zsh' | 'bash' | 'fish';

export interface ShellAliasDeps {
  home: string;
  shell?: string;                                        // $SHELL from the login-shell env; default zsh
  readFile?: (p: string) => Promise<string | null>;      // null when missing
  appendFile?: (p: string, text: string) => Promise<void>;
  writeFile?: (p: string, text: string) => Promise<void>; // rename only (atomic replace)
}

/** basename of $SHELL -> zsh | bash | fish; anything else -> zsh. */
export function shellKind(shell: string | undefined): ShellKind {
  const base = (shell ?? '').split('/').pop()?.replace(/^-/, '') ?? '';
  return base === 'bash' || base === 'fish' || base === 'zsh' ? base : 'zsh';
}

/** zsh -> <home>/.zshrc, bash -> <home>/.bashrc, fish -> <home>/.config/fish/config.fish */
export function rcFileFor(kind: ShellKind, home: string): string {
  switch (kind) {
    case 'bash': return path.join(home, '.bashrc');
    case 'fish': return path.join(home, '.config', 'fish', 'config.fish');
    default: return path.join(home, '.zshrc');
  }
}

function trimHome(home: string): string {
  return home.length > 1 ? home.replace(/\/+$/, '') : home;
}

/**
 * The exact line (without newline):
 * - zsh/bash: `alias claude-work='CLAUDE_CONFIG_DIR="$HOME/.claude-work" command claude'  # added by MuxCode`
 * - fish:     `alias claude-work 'env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude'  # added by MuxCode`
 * The path after `$HOME/` (or the whole non-home path) is escaped for the double quotes and then for the single-quoted body
 * (ARCHITECTURE §5.14), so a dir containing a space, `$`, `"`, `'` or `\` reaches the CLI byte for byte.
 * Throws for an alias not matching ALIAS_RE. (The default profile never gets an alias; callers pass only non-null config dirs.)
 */
export function aliasLine(o: { aliasName: string; configDir: string; home: string; kind: ShellKind }): string {
  if (!ALIAS_RE.test(o.aliasName)) throw new Error(`alias name ${JSON.stringify(o.aliasName)} must match ${ALIAS_RE}`);
  if (typeof o.configDir !== 'string' || !o.configDir.startsWith('/')) {
    throw new Error(`shell aliases need an absolute config dir, got ${JSON.stringify(o.configDir)}`);
  }
  if (/[\0\r\n]/.test(o.configDir)) throw new Error('config dir contains a NUL or line break and cannot be written to an rc file');
  const fish = o.kind === 'fish';
  const home = trimHome(o.home);
  const underHome = home !== '/' && o.configDir.startsWith(`${home}/`) && o.configDir.length > home.length + 1;
  const escDq = (s: string) => s.replace(fish ? /[\\"$]/g : /[\\"$`]/g, (c) => `\\${c}`);
  const dq = underHome ? `$HOME/${escDq(o.configDir.slice(home.length + 1))}` : escDq(o.configDir);
  const body = fish ? `env CLAUDE_CONFIG_DIR="${dq}" claude` : `CLAUDE_CONFIG_DIR="${dq}" command claude`;
  const quoted = fish ? `'${body.replace(/[\\']/g, (c) => `\\${c}`)}'` : `'${body.replace(/'/g, `'\\''`)}'`;
  return fish ? `alias ${o.aliasName} ${quoted}  ${APP_ALIAS_MARKER}` : `alias ${o.aliasName}=${quoted}  ${APP_ALIAS_MARKER}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Finds `alias <name>` definitions (zsh/bash `alias name=`, fish `alias name `) in rc content; 1-based lines. */
export function findAliasLines(content: string, aliasName: string): { line: number; text: string; installedByApp: boolean }[] {
  if (typeof content !== 'string' || !aliasName) return [];
  const n = escapeRegExp(aliasName);
  // alias [-opts] [--] name= | alias name '…' (fish) | name() { … } | function name
  const re = new RegExp(
    `^\\s*(?:alias\\s+(?:-[-\\w]*\\s+)*(['"]?)${n}\\1(?:=|\\s)|(?:function\\s+)?${n}\\s*\\(\\s*\\)|function\\s+${n}(?:\\s|\\{|;|$))`,
  );
  const out: { line: number; text: string; installedByApp: boolean }[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].replace(/\r$/, '');
    if (re.test(text)) out.push({ line: i + 1, text, installedByApp: text.trimEnd().endsWith(APP_ALIAS_MARKER) });
  }
  return out;
}

async function defaultAppend(p: string, text: string): Promise<void> {
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.appendFile(p, text, { encoding: 'utf8', mode: 0o644 });
}

/** Atomic replace of `p` (symlinks resolved first, so a dotfiles link stays a link) keeping the file mode. */
export async function atomicReplaceFile(p: string, text: string): Promise<void> {
  let target = p;
  try {
    target = await fsp.realpath(p);
  } catch {
    target = p;
  }
  let mode = 0o644;
  try {
    mode = (await fsp.stat(target)).mode & 0o7777;
  } catch {
    /* new file */
  }
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.muxcode-${process.pid}-${randomBytes(4).toString('hex')}`);
  const handle = await fsp.open(tmp, 'wx', mode);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.chmod(mode);   // open()'s mode is masked by umask
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fsp.rename(tmp, target);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

/**
 * The rc file as text for a rename, or null when rewriting it could change lines MuxCode never wrote: missing, not valid UTF-8 (a decode
 * and re-encode would turn every such byte into U+FFFD), or hard-linked (the atomic replace would split the link).
 */
async function readRcForRewrite(p: string): Promise<string | null> {
  try {
    const [raw, st] = await Promise.all([fsp.readFile(p), fsp.stat(p)]);
    if (st.nlink > 1) return null;
    const text = raw.toString('utf8');
    return Buffer.from(text, 'utf8').equals(raw) ? text : null;
  } catch {
    return null;
  }
}

/** accounts.previewShellAlias. alreadyPresent = an alias with that name exists in the rc file (any origin). */
export async function previewShellAlias(o: { aliasName: string; configDir: string } & ShellAliasDeps): Promise<ShellAliasPreview> {
  const kind = shellKind(o.shell);
  const file = rcFileFor(kind, trimHome(o.home));
  const line = aliasLine({ aliasName: o.aliasName, configDir: o.configDir, home: o.home, kind });
  const content = (await (o.readFile ?? readTextOrNull)(file)) ?? '';
  const present = findAliasLines(content, o.aliasName).length > 0
    || parseRcContent(content, file, trimHome(o.home)).some((h) => h.aliasName === o.aliasName);   // e.g. `alias a=… claude-work=…`
  return { aliasName: o.aliasName, line, file, alreadyPresent: present };
}

/**
 * accounts.installShellAlias. Idempotent: when the alias already exists it returns that line's info and writes nothing (it rejects,
 * also without writing, when rcParser can tell that existing alias selects a different config dir).
 */
export async function installShellAlias(o: { aliasName: string; configDir: string } & ShellAliasDeps): Promise<ShellAliasInfo> {
  const kind = shellKind(o.shell);
  const home = trimHome(o.home);
  const file = rcFileFor(kind, home);
  const line = aliasLine({ aliasName: o.aliasName, configDir: o.configDir, home, kind });
  const content = await (o.readFile ?? readTextOrNull)(file);
  const existing = findAliasLines(content ?? '', o.aliasName);
  const hits = parseRcContent(content ?? '', file, home).filter((h) => h.aliasName === o.aliasName);
  if (existing.length > 0 || hits.length > 0) {
    // Only the byte-identical string counts (TF 1.3): a literal `~`, a trailing '/' or another dir is a different login.
    if (hits.length > 0 && !hits.some((h) => h.configDir === o.configDir)) {
      const other = hits[0];
      const why = intendedDir(other, home) === o.configDir && other.configDir !== o.configDir
        ? `passes "${other.configDir}", which Claude Code treats as a different profile`
        : `selects a different config dir ("${other.configDir}")`;
      throw new Error(`${file}:${other.line} already defines ${o.aliasName}, and it ${why}`);
    }
    const at = existing[0] ?? { line: hits[0].line, installedByApp: false };
    return { name: o.aliasName, file, line: at.line, installedByApp: at.installedByApp };
  }
  const text = content ?? '';
  const separator = text === '' || text.endsWith('\n') ? '' : '\n';
  const lineNo = (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)) + 1;
  await (o.appendFile ?? defaultAppend)(file, `${separator}${line}\n`);
  return { name: o.aliasName, file, line: lineNo, installedByApp: true };
}

/**
 * On alias rename: rewrites the app-added line `from` (only if it still carries the marker and still defines from.name) to the new
 * name. Returns the updated info, or null when nothing was changed (not app-added, line moved/edited, file missing, not valid UTF-8 or
 * hard-linked: the rewrite must leave every other byte of the file as it was).
 */
export async function renameShellAlias(o: { from: ShellAliasInfo; aliasName: string; configDir: string } & ShellAliasDeps): Promise<ShellAliasInfo | null> {
  const { from } = o;
  if (!from?.installedByApp || !ALIAS_RE.test(o.aliasName)) return null;
  const content = await (o.readFile ?? readRcForRewrite)(from.file);
  if (content === null) return null;
  const lines = content.split('\n');
  const idx = from.line - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= lines.length) return null;
  const current = lines[idx];
  const cr = current.endsWith('\r') ? '\r' : '';
  const match = findAliasLines(current, from.name)[0];
  if (!match?.installedByApp) return null;
  // Another definition of the new name would shadow (or be shadowed by) the renamed line.
  if (findAliasLines(content, o.aliasName).some((l) => l.line !== from.line)) return null;
  if (parseRcContent(content, from.file, trimHome(o.home)).some((h) => h.aliasName === o.aliasName && h.line !== from.line)) return null;
  const kind: ShellKind = from.file.endsWith('.fish') ? 'fish' : 'zsh';   // zsh and bash lines are identical
  const next = aliasLine({ aliasName: o.aliasName, configDir: o.configDir, home: o.home, kind });
  if (`${next}${cr}` === current) return null;
  lines[idx] = `${next}${cr}`;
  await (o.writeFile ?? atomicReplaceFile)(from.file, lines.join('\n'));
  return { name: o.aliasName, file: from.file, line: from.line, installedByApp: true };
}
