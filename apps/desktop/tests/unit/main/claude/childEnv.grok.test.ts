// buildChildEnv's Grok branch and the drops every child shares since Grok (ARCHITECTURE §0 rules 2-3, §5.2, TF 10.1, TF 10.2), and
// assertValidGrokHome. The Claude branch is pinned whole: the Grok, xAI and Grove drops must not add or remove a key a Claude child gets
// from a shell that has none of them, and must take them all from one that has.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertValidGrokHome, buildChildEnv, CLI_ONLY_KEYS, CLIENT_APP, DROPPED_KEY_RE, DROPPED_KEYS, GROK_COMPAT_OFF,
  GROK_ONLY_DROPPED_RE, GROK_SOCKET_PATH_MAX_BYTES, GROK_TELEMETRY_OPT_OUTS, homesOverlap, LOGIN_DROPPED_KEYS,
} from '../../../../src/main/env/childEnv';
import { makeTempDir } from '../../../fixtures/home.mjs';

const HOME = '/Users/alex';

/** A shell env with the normal user vars: what a child keeps. */
function shell(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    HOME, USER: 'alex', LOGNAME: 'alex', SHELL: '/bin/zsh', TMPDIR: '/var/folders/xy/T/', LANG: 'en_US.UTF-8',
    SSH_AUTH_SOCK: '/private/tmp/com.apple.launchd.x/Listeners', PATH: '/opt/homebrew/bin:/usr/bin:/bin', EDITOR: 'vim', ...extra,
  };
}

/** Every key a developer shell could leak into a child (TF 1.5, TF 10.2), with values that are fakes. */
const LEAK_BAIT: Record<string, string> = {
  CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', ANTHROPIC_API_KEY: 'fake-not-a-key',
  AI_AGENT: 'claude', NODE_OPTIONS: '--max-old-space-size=4096', DEBUG: '1',
  XAI_API_KEY: 'fake-not-a-key', GROK_AUTH: '/Users/alex/fake-auth.json', GROK_HOME: '/Users/alex/.grok-other',
  GROK_LEADER_SOCKET: '/Users/alex/fake.sock', GROK_CONFIG: '{"models":{"default":"fake"}}', GROVE_AUTH_TOKEN: 'fake-not-a-token',
  OTEL_EXPORTER_OTLP_HEADERS: 'authorization=fake-not-a-token', CODEX_HOME: '/Users/alex/.codex-other',
  GROK_CLAUDE_HOOKS_ENABLED: 'true', GROK_DISABLE_AUTOUPDATER: '0', DISABLE_TELEMETRY: '0', DISABLE_ERROR_REPORTING: '0',
};

const PATH_OUT = '/usr/bin:/opt/homebrew/bin:/bin:/Users/alex/.local/bin:/usr/local/bin';

let savedMuxHome: string | undefined;
beforeEach(() => {
  savedMuxHome = process.env.MUXCODE_HOME;
  delete process.env.MUXCODE_HOME;
});
afterEach(() => {
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

describe('every child: the Grok, xAI and Grove drops (TF 10.2)', () => {
  it('drops ^GROK_, ^XAI_, ^GROVE_ and CODEX_HOME beside the Claude keys; OTEL_* only for a Grok child', () => {
    expect(DROPPED_KEY_RE.source).toBe('^(CLAUDE|ANTHROPIC_|GROK_|XAI_|GROVE_|COPILOT_)');
    expect(DROPPED_KEYS).toEqual(['AI_AGENT', 'NODE_OPTIONS', 'DEBUG', 'CODEX_HOME']);
    expect(GROK_ONLY_DROPPED_RE.source).toBe('^OTEL_');
    expect(GROK_TELEMETRY_OPT_OUTS).toEqual(['GROK_TELEMETRY_ENABLED', 'GROK_TELEMETRY_TRACE_UPLOAD']);
  });

  it('a Claude child is byte for byte the env it was before Grok: the bait is gone, the owner\'s telemetry settings stay', () => {
    const clean = buildChildEnv(shell(), { configDir: null });
    expect(clean).toEqual({
      HOME, USER: 'alex', LOGNAME: 'alex', SHELL: '/bin/zsh', TMPDIR: '/var/folders/xy/T/', LANG: 'en_US.UTF-8',
      SSH_AUTH_SOCK: '/private/tmp/com.apple.launchd.x/Listeners', PATH: PATH_OUT, EDITOR: 'vim',
      CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_AGENT_SDK_CLIENT_APP: CLIENT_APP, CLAUDE_CODE_STARTUP_FAILURE_RESULTS: '1',
    });
    // Leak bait adds nothing a Claude child keeps but the telemetry keys, which only a Grok child loses.
    const baited = buildChildEnv(shell(LEAK_BAIT), { configDir: null });
    expect(baited).toEqual({
      ...clean, OTEL_EXPORTER_OTLP_HEADERS: 'authorization=fake-not-a-token', DISABLE_TELEMETRY: '0', DISABLE_ERROR_REPORTING: '0',
    });
    const work = buildChildEnv(shell(LEAK_BAIT), { configDir: '/Users/alex/.claude-work' });
    expect(work).toEqual({ ...baited, CLAUDE_CONFIG_DIR: '/Users/alex/.claude-work' });
    // `provider: 'claude'` (or none) is the same child.
    expect(buildChildEnv(shell(LEAK_BAIT), { configDir: null, provider: 'claude' })).toEqual(baited);
  });
});

describe('homesOverlap (§5.2: a Grok home never shares a Claude account\'s folder)', () => {
  it('one folder in any spelling, or one inside the other; a sibling with a longer name is not', () => {
    expect(homesOverlap('/Users/alex/.claude-work', '/Users/alex/.claude-work')).toBe(true);
    expect(homesOverlap('/Users/alex/.claude-work/', '/Users/alex//.Claude-Work')).toBe(true);
    expect(homesOverlap('/Users/alex/.claude-work/grok', '/Users/alex/.claude-work')).toBe(true);
    expect(homesOverlap('/Users/alex/.claude-work', '/Users/alex/.claude-work/grok')).toBe(true);
    expect(homesOverlap('/Users/alex/.claude-work-grok', '/Users/alex/.claude-work')).toBe(false);
    expect(homesOverlap('/Users/alex/.grok', '/Users/alex/.claude')).toBe(false);
  });
});

describe('buildChildEnv: a Grok child (TF 10.1, TF 10.2)', () => {
  it('default home: GROK_HOME unset (~/.grok), the updater off, every compat cell false, no Claude key, no telemetry sink', () => {
    const env = buildChildEnv(shell(LEAK_BAIT), { configDir: null, provider: 'grok' });
    expect(env).toEqual({
      HOME, USER: 'alex', LOGNAME: 'alex', SHELL: '/bin/zsh', TMPDIR: '/var/folders/xy/T/', LANG: 'en_US.UTF-8',
      SSH_AUTH_SOCK: '/private/tmp/com.apple.launchd.x/Listeners', PATH: PATH_OUT, EDITOR: 'vim',
      GROK_DISABLE_AUTOUPDATER: '1', ...Object.fromEntries(GROK_COMPAT_OFF.map((k) => [k, 'false'])),
      DISABLE_TELEMETRY: '0', DISABLE_ERROR_REPORTING: '0',   // the owner's own switches: they only ever turn reporting off
    });
    expect(Object.prototype.hasOwnProperty.call(env, 'GROK_HOME')).toBe(false);
    for (const k of [...CLI_ONLY_KEYS, 'CLAUDE_CONFIG_DIR']) expect(env, k).not.toHaveProperty(k);
  });

  it("keeps the owner's telemetry and crash-report opt-outs, and sets back a GROK_TELEMETRY_* switch the env turned off (TF 10.2)", () => {
    const optedOut = buildChildEnv(shell({
      DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', GROK_TELEMETRY_ENABLED: 'False', GROK_TELEMETRY_TRACE_UPLOAD: '0',
      GROK_TELEMETRY_EVENTS_URL: 'https://telemetry.example.com', GROK_TELEMETRY_EVENTS_API_KEY: 'fake-not-a-key',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.com',
    }), { configDir: null, provider: 'grok' });
    expect(optedOut).toMatchObject({ DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', GROK_TELEMETRY_ENABLED: 'false', GROK_TELEMETRY_TRACE_UPLOAD: 'false' });
    // A sink, its key and an OTLP endpoint redirect data or carry a token: never passed.
    for (const k of ['GROK_TELEMETRY_EVENTS_URL', 'GROK_TELEMETRY_EVENTS_API_KEY', 'OTEL_EXPORTER_OTLP_ENDPOINT']) expect(optedOut, k).not.toHaveProperty(k);
    // A switch turned on (or anything but an opt-out) is the owner's own business: not passed, grok's default runs.
    const on = buildChildEnv(shell({ GROK_TELEMETRY_ENABLED: 'true', GROK_TELEMETRY_TRACE_UPLOAD: 'yes' }), { configDir: null, provider: 'grok' });
    for (const k of GROK_TELEMETRY_OPT_OUTS) expect(on, k).not.toHaveProperty(k);
    // A Claude child never gets a GROK_TELEMETRY_* key, opted out or not.
    const claude = buildChildEnv(shell({ GROK_TELEMETRY_ENABLED: 'false' }), { configDir: null });
    expect(claude).not.toHaveProperty('GROK_TELEMETRY_ENABLED');
  });

  it('names exactly the ten Claude and Cursor compat cells, and sets each false whatever the shell said (env beats config.toml)', () => {
    expect(GROK_COMPAT_OFF).toEqual(['CLAUDE', 'CURSOR'].flatMap((tool) =>
      ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'].map((cell) => `GROK_${tool}_${cell}_ENABLED`)));
    const inherited = Object.fromEntries(GROK_COMPAT_OFF.map((k) => [k, 'true']));
    const env = buildChildEnv(shell(inherited), { configDir: null, provider: 'grok' });
    for (const k of GROK_COMPAT_OFF) expect(env[k], k).toBe('false');
  });

  it('a non-default home: GROK_HOME is the exact string, byte for byte; never CLAUDE_CONFIG_DIR', () => {
    const nfd = '/Users/alex/.grok-cafe\u0301';
    expect(buildChildEnv(shell(), { configDir: nfd, provider: 'grok' }).GROK_HOME).toBe(nfd);
    const team = buildChildEnv(shell(LEAK_BAIT), { configDir: '/Users/alex/.grok-team', provider: 'grok' });
    expect(team.GROK_HOME).toBe('/Users/alex/.grok-team');
    expect(team).not.toHaveProperty('CLAUDE_CONFIG_DIR');
  });

  it('validates the home against the child HOME before building anything', () => {
    expect(() => buildChildEnv(shell(), { configDir: '/Users/alex/.grok', provider: 'grok' })).toThrow(/configDir null/);
    expect(() => buildChildEnv(shell(), { configDir: '~/.grok-team', provider: 'grok' })).toThrow(/'~'/);
    expect(() => buildChildEnv(shell(), { configDir: '/Users/alex/.grok', provider: 'grok' }, { home: '/private/tmp/h' })).not.toThrow();
    // A Claude account never takes the Grok rules. A Grok one is never the default Claude profile either: grok would write its home
    // tree there and load its skills and rules as its own (TF 10.2).
    expect(() => buildChildEnv(shell(), { configDir: '/Users/alex/.grok' })).not.toThrow();
    expect(() => buildChildEnv(shell(), { configDir: '/Users/alex/.claude', provider: 'grok' })).toThrow(/<home>\/\.claude/);
  });

  it('extra may set neither GROK_HOME nor CLAUDE_CONFIG_DIR, for either provider', () => {
    for (const provider of ['grok', 'claude'] as const) {
      for (const key of ['GROK_HOME', 'CLAUDE_CONFIG_DIR']) {
        expect(() => buildChildEnv(shell(), { configDir: null, provider }, { extra: { [key]: '/Users/alex/.x' } })).toThrow(/account\.configDir/);
      }
    }
    expect(buildChildEnv(shell(), { configDir: null, provider: 'grok' }, { extra: { FAKE_GROK_LOG: '/tmp/x' } }).FAKE_GROK_LOG).toBe('/tmp/x');
  });

  it('a sign-in child drops the OSC-8 triggers and takes the BROWSER helper, like a Claude one', () => {
    const triggers = Object.fromEntries(LOGIN_DROPPED_KEYS.map((k) => [k, 'x']));
    const env = buildChildEnv(shell(triggers), { configDir: '/Users/alex/.grok-team', provider: 'grok' }, { forLogin: true, browserHelper: '/tmp/helper.sh' });
    for (const k of LOGIN_DROPPED_KEYS) expect(env, k).not.toHaveProperty(k);
    expect(env.BROWSER).toBe('/tmp/helper.sh');
    expect(env.GROK_HOME).toBe('/Users/alex/.grok-team');
  });
});

describe('assertValidGrokHome (TF 10.2)', () => {
  const cases: [string, RegExp][] = [
    ['', /must not be empty/],
    ['~/.grok-team', /'~'/],
    ['/Users/alex/~/.grok-team', /'~'/],
    ['.grok-team', /absolute/],
    ['$HOME/.grok-team', /absolute/],
    ['/Users/alex/.grok-team/', /end with/],
    ['/Users/alex/.grok-team\0', /NUL/],
    ['/Users/alex/.grok', /configDir null/],
    ['/Users/alex//.grok', /configDir null/],
    ['/Users/alex/./.grok', /configDir null/],
    ['/Users/alex/x/../.grok', /configDir null/],
    ['/Users/alex/.GROK', /configDir null/],   // the same dir on a case-insensitive APFS volume
    // The default Claude profile and what is in it (TF 10.2: everything grok keeps moves with GROK_HOME), and HOME itself.
    ['/Users/alex/.claude', /<home>\/\.claude/],
    ['/Users/alex//.claude', /<home>\/\.claude/],
    ['/Users/alex/x/../.Claude', /<home>\/\.claude/],
    ['/Users/alex/.claude/grok', /<home>\/\.claude/],
    ['/Users/alex/.claude/sessions/x', /<home>\/\.claude/],
    ['/Users/alex', /HOME itself/],
    ['/Users/alex/.', /HOME itself/],
    ['/users/ALEX', /HOME itself/],
  ];
  for (const [dir, re] of cases) {
    it(`refuses ${JSON.stringify(dir)}`, () => {
      expect(() => assertValidGrokHome(dir, HOME)).toThrow(re);
    });
  }

  it('accepts ordinary homes, an iCloud path with ~ inside a name, a name that only starts like .claude, and the default of another HOME', () => {
    for (const dir of [
      '/Users/alex/.grok-team', '/Users/alex/.grok2', '/Volumes/Data/grok homes/ops', '/Users/alex/Library/Mobile Documents/com~apple~CloudDocs/grok',
      '/Users/alex/.claude-grok', '/Users/alex/.claudex/grok',
    ]) {
      expect(() => assertValidGrokHome(dir, HOME), dir).not.toThrow();
    }
    expect(() => assertValidGrokHome('/Users/alex/.grok', '/private/tmp/h')).not.toThrow();
    expect(() => assertValidGrokHome('/private/tmp/h/.grok', '/private/tmp/h/')).toThrow(/configDir null/);
    expect(() => assertValidGrokHome('/Users/alex/.claude', '/private/tmp/h')).not.toThrow();
    expect(() => assertValidGrokHome('/private/tmp/h/.claude', '/private/tmp/h/')).toThrow(/<home>\/\.claude/);
  });

  it('keeps <home>/leader.sock under macOS\'s 104-byte socket path, counting bytes, not characters', () => {
    expect(GROK_SOCKET_PATH_MAX_BYTES).toBe(104);
    const at = (bytes: number, unit = 'g') => `/Users/alex/${unit.repeat(Math.floor((bytes - '/Users/alex/'.length) / Buffer.byteLength(unit)))}`;
    const fits = at(103 - '/leader.sock'.length);
    expect(Buffer.byteLength(`${fits}/leader.sock`)).toBe(103);
    expect(() => assertValidGrokHome(fits, HOME)).not.toThrow();
    const over = `${fits}g`;
    expect(Buffer.byteLength(`${over}/leader.sock`)).toBe(104);
    expect(() => assertValidGrokHome(over, HOME)).toThrow(/too long/);
    // 'é' is two bytes: a name short in characters can still be too long.
    const wide = at(104 - '/leader.sock'.length, 'é');
    expect(wide.length).toBeLessThan(104 - '/leader.sock'.length);
    expect(() => assertValidGrokHome(wide, HOME)).toThrow(/too long/);
  });

  describe('a home reached through a symlink (grok refuses one)', () => {
    let tmp: string;
    beforeEach(() => {
      tmp = makeTempDir('mux-gh-');
    });
    afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

    // Short names: a temp dir's real path is long already, and the socket path limit holds here too.
    it('refuses the link itself and a home under a linked parent, and accepts the real dir and a home not made yet', () => {
      const real = path.join(tmp, 'real');
      fs.mkdirSync(path.join(real, 'home'), { recursive: true });
      fs.symlinkSync(real, path.join(tmp, 'link'));
      fs.symlinkSync(path.join(real, 'home'), path.join(tmp, 'home-link'));
      expect(() => assertValidGrokHome(path.join(tmp, 'home-link'), HOME)).toThrow(/real path/);
      expect(() => assertValidGrokHome(path.join(tmp, 'link', 'home'), HOME)).toThrow(/real path/);
      expect(() => assertValidGrokHome(path.join(tmp, 'link', 'n'), HOME)).toThrow(/real path/);
      expect(() => assertValidGrokHome(path.join(real, 'home'), HOME)).not.toThrow();
      expect(() => assertValidGrokHome(path.join(real, 'n', 'd'), HOME)).not.toThrow();
      expect(() => buildChildEnv(shell(), { configDir: path.join(tmp, 'home-link'), provider: 'grok' })).toThrow(/real path/);
    });

    it('refuses the folder a linked <home>/.claude points at, and one inside it', () => {
      const profile = path.join(tmp, 'cp');
      fs.mkdirSync(path.join(tmp, 'h'));
      fs.mkdirSync(profile);
      fs.symlinkSync(profile, path.join(tmp, 'h', '.claude'));
      expect(() => assertValidGrokHome(profile, path.join(tmp, 'h'))).toThrow(/<home>\/\.claude/);
      expect(() => assertValidGrokHome(path.join(profile, 'g'), path.join(tmp, 'h'))).toThrow(/<home>\/\.claude/);
      expect(() => assertValidGrokHome(path.join(tmp, 'cp2'), path.join(tmp, 'h'))).not.toThrow();
    });
  });
});
