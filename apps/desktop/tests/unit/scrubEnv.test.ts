// The vitest setupFile's drop list (tests/setup/scrubEnv.ts, docs/ARCHITECTURE.md §0 rule 8): what a developer's shell exports never
// reaches a test, the Grok experiment switches included; what a test sets for itself (MUXCODE_HOME, the fake CLIs' knobs) is not its concern.
import { describe, expect, it } from 'vitest';
import { scrubEnv } from '../setup/scrubEnv';

describe('scrubEnv', () => {
  it('drops Claude, Anthropic, Grok, xAI, Grove, fake-grok and CODEX_HOME keys, the Grok experiment switches and git repo keys', () => {
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work', CLAUDECODE: '1', ANTHROPIC_API_KEY: 'fake-not-a-key', AI_AGENT: 'claude',
      GROK_HOME: '/Users/alex/.grok-other', XAI_API_KEY: 'fake-not-a-key', GROVE_AUTH_TOKEN: 'fake-not-a-token', CODEX_HOME: '/Users/alex/.codex',
      FAKE_GROK_SCENARIO: 'write',
      // A developer trying the experiment (`npm run dev`) has these exported: with them every service graph would run a real grok.
      MUXCODE_EXPERIMENTAL_GROK: '1', MUXCODE_GROK_BIN: '/opt/grok-native',
      GIT_DIR: '/Users/alex/harbor/.git', GIT_WORK_TREE: '/Users/alex/harbor',
      // Kept: not a profile, a credential or a binary choice of the developer's.
      HOME: '/Users/alex', PATH: '/usr/bin:/bin', MUXCODE_HOME: '/tmp/muxcode-home', FAKE_CLAUDE_LOG: '/tmp/fake.log', GIT_CONFIG_NOSYSTEM: '1',
    };
    scrubEnv(env);
    expect(env).toEqual({ HOME: '/Users/alex', PATH: '/usr/bin:/bin', MUXCODE_HOME: '/tmp/muxcode-home', FAKE_CLAUDE_LOG: '/tmp/fake.log', GIT_CONFIG_NOSYSTEM: '1' });
  });
});
