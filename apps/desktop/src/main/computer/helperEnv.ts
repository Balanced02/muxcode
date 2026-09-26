// The environment main hands the computer helper's processes: `open` (and through it the helper itself), muxcode-peercheck, and the
// fake (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// `open -a` passes ITS OWN environment to the app it launches (verified on macOS 27.0: a variable set on `open`'s command line is in
// the helper's `ps eww`; with `env -i` the helper had only that and launchd's basics). So this env IS the helper's. It is
// buildChildEnv()'s (ARCHITECTURE §0 rule 3: no inherited CLAUDE*, ANTHROPIC_*, AI_AGENT, NODE_OPTIONS or DEBUG), without the two keys
// buildChildEnv adds for the CLI, which mean nothing to the helper.

import { buildChildEnv } from '../env/childEnv';

export const CLI_ONLY_KEYS: readonly string[] = ['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP'];

export function helperChildEnv(base: Record<string, string | undefined>, home?: string): Record<string, string> {
  const env = buildChildEnv(base, { configDir: null }, home ? { home } : undefined);
  for (const key of CLI_ONLY_KEYS) delete env[key];
  return env;
}
