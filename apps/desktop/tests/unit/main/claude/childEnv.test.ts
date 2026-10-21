// buildChildEnv / sanitizePath (ARCHITECTURE §0 rules 2-3, §5.2, TF 1.3, TF 1.5, TF 1.8).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertValidConfigDir, buildChildEnv, CLI_ONLY_KEYS, CLIENT_APP, LOGIN_DROPPED_KEYS, sanitizePath, sanitizePathFor, STARTUP_FAILURE_RESULTS_ENV,
} from '../../../../src/main/env/childEnv';
import pkg from '../../../../package.json';

const HOME = '/Users/alex';

function base(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    HOME, USER: 'alex', LOGNAME: 'alex', SHELL: '/bin/zsh', TMPDIR: '/var/folders/xy/T/', LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8', LC_CTYPE: 'UTF-8', SSH_AUTH_SOCK: '/private/tmp/com.apple.launchd.x/Listeners',
    PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin', EDITOR: 'vim', GOPATH: '/Users/alex/go', ...extra,
  };
}

let savedMuxHome: string | undefined;
beforeEach(() => {
  savedMuxHome = process.env.MUXCODE_HOME;
  delete process.env.MUXCODE_HOME;
});
afterEach(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

describe('buildChildEnv: dropped keys (TF 1.5)', () => {
  const categories: Record<string, string[]> = {
    'auth overrides': [
      'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR', 'CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN',
      'CLAUDE_CODE_OAUTH_SCOPES', 'CLAUDE_CODE_OAUTH_CLIENT_ID', 'CLAUDE_CODE_CUSTOM_OAUTH_URL', 'CLAUDE_SECURESTORAGE_CONFIG_DIR',
      'CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_SUBSCRIPTION_TYPE', 'CLAUDE_CODE_RATE_LIMIT_TIER', 'CLAUDE_CODE_ACCOUNT_UUID',
      'CLAUDE_CODE_USER_EMAIL', 'CLAUDE_CODE_ORGANIZATION_UUID', 'CLAUDE_CODE_SDK_HAS_OAUTH_REFRESH',
      'CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH',
    ],
    'parent-session leakage': [
      'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_MESSAGING_SOCKET',
      'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_CODE_SESSION_KIND', 'CLAUDE_BG_BACKEND',
      'CLAUDE_BG_AUTH_SNAPSHOT_PATH', 'CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_AGENT_SDK_VERSION',
    ],
    'behaviour breakers': [
      'CLAUDE_CODE_RETRY_WATCHDOG', 'CLAUDE_CODE_PROJECT_DIR_NAME', 'CLAUDE_CODE_REMOTE_MEMORY_DIR', 'CLAUDE_CODE_OAUTH_401_WAIT_MS',
      'CLAUDE_CONFIG_DIR',
    ],
    'future variants (prefix match)': ['CLAUDE_SOMETHING_NEW', 'CLAUDEX', 'ANTHROPIC_FUTURE_FLAG'],
    // TF 10.2: Grok's credential fallback, auth / home / config / leader overrides, a compat cell, Grove's token and socket, CODEX_HOME.
    'grok, xai and grove keys (TF 10.2)': [
      'XAI_API_KEY', 'XAI_API_KEYS', 'GROK_CODE_XAI_API_KEY', 'GROK_AUTH', 'GROK_AUTH_PATH', 'GROK_AUTH_PROVIDER_ACCESS_TOKEN', 'GROK_HOME',
      'GROK_CONFIG', 'GROK_CONFIG_PATH', 'GROK_LEADER_SOCKET', 'GROK_CLAUDE_HOOKS_ENABLED', 'GROK_DISABLE_AUTOUPDATER', 'GROVE_AUTH_TOKEN',
      'GROVE_CONTROL_SOCK',
    ],
    'other dropped keys': ['AI_AGENT', 'NODE_OPTIONS', 'DEBUG', 'CODEX_HOME'],
  };

  for (const [category, keys] of Object.entries(categories)) {
    it(`drops ${category}`, () => {
      const inherited = Object.fromEntries(keys.map((k) => [k, 'inherited-value']));
      for (const configDir of [null, '/Users/alex/.claude-work']) {
        const env = buildChildEnv(base(inherited), { configDir });
        for (const k of keys) {
          if (k === 'CLAUDE_CODE_ENTRYPOINT') expect(env[k]).toBe('sdk-ts');
          else if (k === 'CLAUDE_AGENT_SDK_CLIENT_APP') expect(env[k]).toBe(CLIENT_APP);
          else if (k === 'CLAUDE_CONFIG_DIR') expect(env[k]).toBe(configDir ?? undefined);
          else expect(env, `${k} leaked`).not.toHaveProperty(k);
        }
      }
    });
  }

  it('keeps look-alike keys that do not match the prefixes', () => {
    const lookAlikes = { MY_CLAUDE_DIR: 'x', ANTHROPIC: 'x', anthropic_api_key: 'x', NODE_ENV: 'production', DEBUGGER: 'x', GROK: 'x', MY_GROK_HOME: 'x',
      xai_api_key: 'x', XAI: 'x', GROVE: 'x', CODEX_HOME_X: 'x' };
    expect(buildChildEnv(base(lookAlikes), { configDir: null })).toMatchObject(lookAlikes);
  });

  it('drops the OSC-8 hyperlink triggers only for login (TF 1.8)', () => {
    const triggers = { TERM_PROGRAM: 'iTerm.app', LC_TERMINAL: 'iTerm2', WT_SESSION: 'x', TERMINAL_EMULATOR: 'JetBrains-JediTerm', FORCE_HYPERLINK: '1' };
    expect(Object.keys(triggers).sort()).toEqual([...LOGIN_DROPPED_KEYS].sort());
    const session = buildChildEnv(base(triggers), { configDir: null });
    expect(session).toMatchObject(triggers);
    const login = buildChildEnv(base(triggers), { configDir: '/Users/alex/.claude-client' }, { forLogin: true, browserHelper: '/tmp/helper.sh' });
    for (const k of Object.keys(triggers)) expect(login).not.toHaveProperty(k);
    expect(login.BROWSER).toBe('/tmp/helper.sh');
    expect(login.LC_ALL).toBe('en_US.UTF-8');   // other LC_* stay
  });

  it('keeps the normal user environment', () => {
    const env = buildChildEnv(base(), { configDir: null });
    for (const k of ['HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'SSH_AUTH_SOCK', 'EDITOR', 'GOPATH']) {
      expect(env[k], k).toBe(base()[k]);
    }
  });

  it('skips undefined values and never mutates the base', () => {
    const b = base({ EMPTY: undefined, CLAUDECODE: '1' });
    const copy = { ...b };
    const env = buildChildEnv(b, { configDir: null });
    expect(env).not.toHaveProperty('EMPTY');
    expect(b).toEqual(copy);
    for (const v of Object.values(env)) expect(typeof v).toBe('string');
  });
});

describe('buildChildEnv: set keys', () => {
  it('default account: CLAUDE_CONFIG_DIR unset, entrypoint + client app set', () => {
    const env = buildChildEnv(base({ CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work' }), { configDir: null });
    expect(Object.prototype.hasOwnProperty.call(env, 'CLAUDE_CONFIG_DIR')).toBe(false);
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBe('sdk-ts');
    expect(env.CLAUDE_AGENT_SDK_CLIENT_APP).toBe(`muxcode/${pkg.version}`);
  });

  it('asks the CLI to report a start-up failure as a result frame (TF 5.15), whatever the shell had, and names it a CLI-only key', () => {
    for (const inherited of [{}, { CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '0' }, { CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '' }]) {
      for (const configDir of [null, '/Users/alex/.claude-work']) {
        expect(buildChildEnv(base(inherited), { configDir })[STARTUP_FAILURE_RESULTS_ENV]).toBe('1');
      }
    }
    expect(STARTUP_FAILURE_RESULTS_ENV).toBe('CLAUDE_CODE_STARTUP_FAILURE_RESULTS');
    expect(CLI_ONLY_KEYS).toEqual(['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CODE_STARTUP_FAILURE_RESULTS']);
  });

  it('custom account: exact string, byte for byte', () => {
    const nfd = '/Users/alex/.claude-cafe\u0301';
    expect(buildChildEnv(base(), { configDir: nfd }).CLAUDE_CONFIG_DIR).toBe(nfd);
    expect(buildChildEnv(base(), { configDir: '/Users/alex/Library/Mobile Documents/com~apple~CloudDocs/claude' }).CLAUDE_CONFIG_DIR)
      .toBe('/Users/alex/Library/Mobile Documents/com~apple~CloudDocs/claude');
  });

  it('guarantees HOME and USER', () => {
    const env = buildChildEnv({ PATH: '/usr/bin' }, { configDir: null });
    expect(env.HOME).toBeTruthy();
    expect(env.USER).toBeTruthy();
    const empty = buildChildEnv({ HOME: '', USER: '' }, { configDir: null });
    expect(empty.HOME).not.toBe('');
    expect(empty.USER).not.toBe('');
  });

  it('opts.home / opts.user win; MUXCODE_HOME is the next default', () => {
    expect(buildChildEnv(base(), { configDir: null }, { home: '/Users/alex/tmp-home', user: 'tester' })).toMatchObject({ HOME: '/Users/alex/tmp-home', USER: 'tester' });
    process.env.MUXCODE_HOME = '/private/tmp/muxcode-home-x';
    expect(buildChildEnv(base(), { configDir: null }).HOME).toBe('/private/tmp/muxcode-home-x');
  });

  it('extra is applied last but cannot set CLAUDE_CONFIG_DIR', () => {
    const env = buildChildEnv(base({ TERM: 'dumb' }), { configDir: null }, { extra: { TERM: 'xterm-256color', FAKE_X: '1', CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: 'true' } });
    expect(env).toMatchObject({ TERM: 'xterm-256color', FAKE_X: '1', CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: 'true' });
    expect(() => buildChildEnv(base(), { configDir: null }, { extra: { CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work' } })).toThrow(/account\.configDir/);
  });

  it('PATH is sanitized', () => {
    const env = buildChildEnv(base(), { configDir: null });
    expect(env.PATH.split(':')[0]).toBe('/usr/bin');
    expect(env.PATH.split(':')).toContain('/Users/alex/.local/bin');
  });
});

describe('buildChildEnv: config dir validation (TF 1.3)', () => {
  const cases: [string, RegExp][] = [
    ['', /must not be empty/],
    ['~/.claude-work', /'~'/],
    ['/Users/alex/~/.claude-work', /'~'/],
    ['.claude-work', /absolute/],
    ['$HOME/.claude-work', /absolute/],
    ['/Users/alex/.claude-work/', /trailing|end with/],
    ['/Users/alex/.claude', /use configDir null/],
    ['/Users/alex/.claude-work\0', /NUL/],
  ];
  for (const [dir, re] of cases) {
    it(`rejects ${JSON.stringify(dir)}`, () => {
      expect(() => buildChildEnv(base(), { configDir: dir })).toThrow(re);
      expect(() => assertValidConfigDir(dir, HOME)).toThrow(re);
    });
  }

  it('checks <home>/.claude against the child HOME', () => {
    expect(() => buildChildEnv(base(), { configDir: '/Users/alex/.claude' }, { home: '/private/tmp/h' })).not.toThrow();
    expect(() => buildChildEnv(base(), { configDir: '/private/tmp/h/.claude' }, { home: '/private/tmp/h' })).toThrow(/configDir null/);
    expect(() => assertValidConfigDir('/Users/alex/.claude', '/Users/alex/')).toThrow(/configDir null/);
  });

  it('accepts ordinary custom dirs', () => {
    for (const dir of ['/Users/alex/.claude-work', '/Users/alex/.claude-client', '/Volumes/Data/claude profiles/ops', '/Users/alex/.claude2']) {
      expect(() => assertValidConfigDir(dir, HOME)).not.toThrow();
    }
  });
});

describe('sanitizePath', () => {
  const H = '/Users/alex';
  it('puts /usr/bin first and appends the missing install dirs in order', () => {
    expect(sanitizePathFor('/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin', H))
      .toBe('/usr/bin:/opt/homebrew/bin:/usr/local/bin:/bin:/Users/alex/.local/bin');
    expect(sanitizePathFor('/usr/bin:/bin:/usr/sbin:/sbin', H))
      .toBe('/usr/bin:/bin:/usr/sbin:/sbin:/Users/alex/.local/bin:/opt/homebrew/bin:/usr/local/bin');
  });

  it('a `security` shim dir can never precede /usr/bin', () => {
    const out = sanitizePathFor('/Users/alex/bin:/Users/alex/.local/bin:/opt/homebrew/bin', H).split(':');
    expect(out[0]).toBe('/usr/bin');
  });

  it('dedupes (trailing slashes included), drops empty and relative entries, expands ~', () => {
    expect(sanitizePathFor('/usr/bin/::.:bin:/opt/homebrew/bin/:/opt/homebrew/bin:~/.local/bin:~/bin:/usr/bin', H))
      .toBe('/usr/bin:/opt/homebrew/bin:/Users/alex/.local/bin:/Users/alex/bin:/usr/local/bin');
  });

  it('undefined / empty PATH starts from the launchd default', () => {
    for (const p of [undefined, '']) {
      expect(sanitizePathFor(p, H)).toBe('/usr/bin:/bin:/usr/sbin:/sbin:/Users/alex/.local/bin:/opt/homebrew/bin:/usr/local/bin');
    }
  });

  it('is idempotent and has no duplicates', () => {
    const once = sanitizePathFor('/a:/usr/local/bin:/b:/usr/bin:/a', H);
    expect(sanitizePathFor(once, H)).toBe(once);
    const parts = once.split(':');
    expect(new Set(parts).size).toBe(parts.length);
  });

  it('sanitizePath uses MUXCODE_HOME for ~/.local/bin', () => {
    process.env.MUXCODE_HOME = '/private/tmp/muxcode-home-y';
    expect(sanitizePath('/bin')).toBe('/usr/bin:/bin:/private/tmp/muxcode-home-y/.local/bin:/opt/homebrew/bin:/usr/local/bin');
  });
});
