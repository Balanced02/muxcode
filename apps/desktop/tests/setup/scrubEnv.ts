// Loaded by vitest before every test file (vitest.config.ts `setupFiles`).
// Removes inherited Claude/Anthropic variables so no test can accidentally select or talk to a real profile
// (docs/ARCHITECTURE.md §0 rule 8, TF 1.5), and git's repository-selecting variables, which are set when `npm test` runs inside a
// git hook and would point the temp-repo tests at the outer repository (ARCHITECTURE §5.11).
const GIT_REPO_KEYS = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR',
  'GIT_PREFIX', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES',
]);
for (const key of Object.keys(process.env)) {
  if (/^(CLAUDE|ANTHROPIC_)/.test(key) || key === 'AI_AGENT' || GIT_REPO_KEYS.has(key)) {
    delete process.env[key];
  }
}
