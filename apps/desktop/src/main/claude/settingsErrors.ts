// "Settings not loaded" (docs/technical-findings.md TF 5.6 get_settings, TF 8.1 settings skew; ARCHITECTURE §5.8). A settings file the
// CLI cannot validate is dropped WHOLE, silently: nothing reaches stderr or any stream frame. The one place that says so is get_settings'
// `errors: [{ file, path, message }]` (SDKSettingsParseError; no `errors` key when every file loaded), on 2.1.280 and 2.1.284 alike.
// That is how the owner's `"attribution": false` — valid for the terminal's newer CLI — switched off every user setting of the pinned 2.1.280.
//
// MuxCode reads it from the get_settings it already sends after each spawn and says which file was skipped and which key did it. The
// CLI's own `message` is left out: on 2.1.280 it read "Expected number, but received undefined" whatever the file held. On 2.1.321 and
// 2.1.322 it names the fault ("Invalid or malformed JSON", "Expected number, but received string"; TF 8.4's 2.1.322 pass), so it could now
// be shown; it is not yet.

import path from 'node:path';

/** One entry of get_settings `errors` (SDK SDKSettingsParseError): the file, the key path that failed ('' = the whole file). */
export interface SettingsParseError {
  file: string;
  path: string;
  message?: string;
}

/** get_settings `errors`, leniently: entries without a string `file` are dropped, a missing `path` is the whole file. */
export function settingsErrorsOf(response: unknown): SettingsParseError[] {
  if (!response || typeof response !== 'object') return [];
  const errors = (response as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  const out: SettingsParseError[] = [];
  for (const e of errors) {
    if (!e || typeof e !== 'object') continue;
    const r = e as Record<string, unknown>;
    if (typeof r.file !== 'string' || !r.file.trim()) continue;
    const error: SettingsParseError = { file: r.file, path: typeof r.path === 'string' ? r.path : '' };
    if (typeof r.message === 'string') error.message = r.message;
    out.push(error);
  }
  return out;
}

/** `~/…` for a file under `home`, else the path as it is. */
function tildePath(file: string, home: string | undefined): string {
  if (!home) return file;
  const rel = path.relative(home, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel}` : file;
}

/**
 * One warning line per skipped file: "Claude Code didn't load ~/.claude-work/settings.json: its `attribution` setting isn't valid for
 * this version of Claude Code, so none of that file's settings apply to this session." A file whose `path` is '' is not a valid settings
 * object at all (bad JSON, comments, not an object). Several keys of one file are named together.
 */
export function settingsSkippedNotes(errors: readonly SettingsParseError[], home?: string): string[] {
  const byFile = new Map<string, string[]>();
  for (const e of errors) {
    const keys = byFile.get(e.file) ?? [];
    if (!keys.includes(e.path)) keys.push(e.path);
    byFile.set(e.file, keys);
  }
  return [...byFile].map(([file, keys]) => {
    const where = `Claude Code didn't load ${tildePath(file, home)}`;
    const named = keys.filter(Boolean).map((k) => `\`${k}\``);
    if (named.length === 0 || keys.includes('')) {
      return `${where}: it isn't a valid settings file (JSON, one object), so none of its settings apply to this session.`;
    }
    const which = named.length === 1 ? `its ${named[0]} setting isn't` : `its ${named.slice(0, -1).join(', ')} and ${named[named.length - 1]} settings aren't`;
    return `${where}: ${which} valid for this version of Claude Code, so none of that file's settings apply to this session.`;
  });
}
