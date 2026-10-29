// The vitest setupFile's drop list (tests/setup/scrubEnv.ts, docs/ARCHITECTURE.md §0 rule 8): what a developer's shell exports never
// reaches a test, its MUXCODE_GROK_BIN included; what a test sets for itself (MUXCODE_HOME, the fake CLIs' knobs) is not its concern.
import { describe, expect, it } from 'vitest';
import { scrubEnv } from '../setup/scrubEnv';

describe('scrubEnv', () => {
  it('drops Claude, Anthropic, Grok, xAI, Grove, fake-grok and CODEX_HOME keys, MUXCODE_GROK_BIN and git repo keys', () => {
    const env: NodeJS.ProcessEnv = {
      CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work', CLAUDECODE: '1', ANTHROPIC_API_KEY: 'fake-not-a-key', AI_AGENT: 'claude',
      GROK_HOME: '/Users/alex/.grok-other', XAI_API_KEY: 'fake-not-a-key', GROVE_AUTH_TOKEN: 'fake-not-a-token', CODEX_HOME: '/Users/alex/.codex',
      COPILOT_HOME: '/Users/alex/.copilot-other', COPILOT_GITHUB_TOKEN: 'fake-not-a-token', FAKE_COPILOT_SCENARIO: 'write',
      FAKE_GROK_SCENARIO: 'write',
      // A developer pointing `npm run dev` at a grok or copilot has these exported: with them every service graph would run that binary.
      MUXCODE_GROK_BIN: '/opt/grok-native', MUXCODE_COPILOT_BIN: '/opt/copilot',
      GIT_DIR: '/Users/alex/harbor/.git', GIT_WORK_TREE: '/Users/alex/harbor',
      // Kept: not a profile, a credential or a binary choice of the developer's.
      HOME: '/Users/alex', PATH: '/usr/bin:/bin', MUXCODE_HOME: '/tmp/muxcode-home', FAKE_CLAUDE_LOG: '/tmp/fake.log', GIT_CONFIG_NOSYSTEM: '1',
    };
    scrubEnv(env);
    expect(env).toEqual({ HOME: '/Users/alex', PATH: '/usr/bin:/bin', MUXCODE_HOME: '/tmp/muxcode-home', FAKE_CLAUDE_LOG: '/tmp/fake.log', GIT_CONFIG_NOSYSTEM: '1' });
  });
});
