// Loaded by vitest before every test file (vitest.config.ts `setupFiles`).
// Removes inherited Claude/Anthropic variables, and Grok/xAI/Grove ones and every CODEX_* (TF 10.2: an inherited GROK_HOME or XAI_API_KEY
// selects a real Grok home or bills a real key), so no test can accidentally select or talk to a real profile (docs/ARCHITECTURE.md §0
// rule 8, TF 1.5), and git's repository-selecting variables, which are set when `npm test` runs inside a git hook and would point the
// temp-repo tests at the outer repository (ARCHITECTURE §5.11).
// Also MuxCode's own Grok binary switch and the fake's knobs: a developer's MUXCODE_GROK_BIN would make every createServices that injects
// no `resolveGrokBinary` run the binary it names. Without it, the default resolve never searches the PATH (where `npm i -g` puts the real
// grok, beside node) for a home that is not the OS user's own, and every test passes a temp home (grok/binary.ts `searchPath`). A test
// that wants a grok sets MUXCODE_GROK_BIN to the fake itself (tests/integration/grok/grokBinaryServices.test.ts).
//
// It also switches the remote control DNS-SD announcement off (MUXCODE_MDNS, REMOTE.md §5.1): `createServices` builds the real
// advertiser, which would otherwise start `/usr/bin/dns-sd` for every test that turns remote access on and announce a throwaway
// port on whatever network the suite is run on. The advertiser's own tests pass their environment in and never read this one.
const GIT_REPO_KEYS = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR',
  'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES',
]);
const MUXCODE_GROK_KEYS = new Set(['MUXCODE_GROK_BIN']);

/** Deletes, in place, every key of `env` a test must never inherit. Exported for its own test; this file runs it on process.env. */
export function scrubEnv(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    if (
      /^(CLAUDE|ANTHROPIC_|GROK_|XAI_|GROVE_|COPILOT_|CODEX_|FAKE_GROK_|FAKE_COPILOT_|FAKE_CODEX_)/.test(key) || key === 'AI_AGENT' || MUXCODE_GROK_KEYS.has(key)
      || key === 'MUXCODE_COPILOT_BIN' || key === 'MUXCODE_CODEX_BIN'
      || GIT_REPO_KEYS.has(key)
    ) {
      delete env[key];
    }
  }
}

scrubEnv(process.env);
process.env.MUXCODE_MDNS = 'off';
