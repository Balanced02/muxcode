// Redaction for CLI output that becomes UI text (§0 rule 1): session errors, probe errors, sign-in errors, auth status warnings and
// handoff notices. Every stderr-derived string the renderer can show goes through `stderrForUi` (or `redactForUi` for a single message).

/** Env keys whose values must never reach a UI error text (the child env keeps every non-CLAUDE/ANTHROPIC key, §5.2). */
export const SECRET_KEY_RE = /TOKEN|SECRET|PASSW|API_?KEY|ACCESS_?KEY|PRIVATE|CREDENTIAL|AUTH|COOKIE|SESSION/i;

/** ClaudeProcess keeps non-JSON stdout lines in its stderr tail with this prefix (ClaudeProcess.stderrTail). */
const STDOUT_ECHO_RE = /^\[stdout, not JSON\].*$/gm;

/** Longest UI text `stderrForUi` returns (the end is kept). */
export const STDERR_UI_MAX_CHARS = 2000;

/**
 * Token-shaped strings (`sk-ant-…`, `Bearer …` / `Basic …`, `key=value` pairs of secret-looking keys) and the values of secret-looking
 * env keys of the child replaced by `[redacted]`.
 */
export function redactForUi(text: string, env: Record<string, string | undefined> = {}): string {
  let out = String(text ?? '');
  for (const [key, value] of Object.entries(env)) {
    if (SECRET_KEY_RE.test(key) && typeof value === 'string' && value.length >= 6) out = out.split(value).join('[redacted]');
  }
  return out
    .replace(/sk-ant-[A-Za-z0-9_-]{6,}/g, 'sk-ant-[redacted]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [redacted]')
    .replace(/\b([A-Za-z0-9_]*(?:token|secret|passw(?:or)?d|api[_-]?key|access[_-]?key)[A-Za-z0-9_]*)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi, '$1$2[redacted]')
    // Credentials in a URL (an authenticated proxy echoed in an error): scheme://user:password@host.
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@');
}

/**
 * The last `n` non-empty lines of a stderr tail for a UI error: ClaudeProcess's non-JSON stdout echoes dropped, secrets redacted
 * (redactForUi, before anything is cut), at most STDERR_UI_MAX_CHARS.
 */
export function stderrForUi(tail: string, n: number, env: Record<string, string | undefined> = {}): string {
  if (!Number.isFinite(n) || n < 1) return '';
  const lines = String(tail ?? '').replace(STDOUT_ECHO_RE, '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-Math.floor(n));
  if (lines.length === 0) return '';
  return redactForUi(lines.join('\n'), env).slice(-STDERR_UI_MAX_CHARS);
}
