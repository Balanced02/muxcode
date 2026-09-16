// rcParser table (ARCHITECTURE §5.6, TF 2 step 1b and the earlier-menu-bar-app bug list in TF 2 / 7.2). Placeholder home: /Users/alex
import { describe, expect, it } from 'vitest';
import { intendedDir, parseRcContent, RC_FILES, rcDialect } from '../../../../src/main/accounts/rcParser';

const HOME = '/Users/alex';
const ZSHRC = `${HOME}/.zshrc`;
const BASHRC = `${HOME}/.bashrc`;
const FISH = `${HOME}/.config/fish/config.fish`;

type Row = { name: string; src: string; file?: string; want: { aliasName?: string; configDir: string; literal?: string; line?: number }[] };

const ROWS: Row[] = [
  // --- alias forms ---
  { name: 'single-quoted alias with ~ (expanded when the alias runs)', src: `alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'`,
    want: [{ aliasName: 'claude-work', configDir: `${HOME}/.claude-work`, literal: '~/.claude-work', line: 1 }] },
  { name: 'double-quoted alias', src: `alias claude-work="CLAUDE_CONFIG_DIR=$HOME/.claude-work claude"`,
    want: [{ aliasName: 'claude-work', configDir: `${HOME}/.claude-work` }] },
  { name: '$HOME inside a single-quoted alias body', src: `alias cw='CLAUDE_CONFIG_DIR=$HOME/.claude-work claude'`,
    want: [{ aliasName: 'cw', configDir: `${HOME}/.claude-work`, literal: '$HOME/.claude-work' }] },
  { name: '${HOME} inside a single-quoted alias body', src: `alias cw='CLAUDE_CONFIG_DIR=\${HOME}/.claude-work claude'`,
    want: [{ aliasName: 'cw', configDir: `${HOME}/.claude-work` }] },
  { name: 'app-installed alias line (double quotes inside single quotes)', src: `alias claude-client='CLAUDE_CONFIG_DIR="$HOME/.claude-client" command claude'  # added by MuxCode`,
    want: [{ aliasName: 'claude-client', configDir: `${HOME}/.claude-client` }] },
  { name: 'absolute path', src: `alias claude-ops='CLAUDE_CONFIG_DIR=/Volumes/Work/claude-ops claude'`,
    want: [{ aliasName: 'claude-ops', configDir: '/Volumes/Work/claude-ops' }] },
  { name: 'quoted value inside an alias keeps a literal ~', src: `alias cw="CLAUDE_CONFIG_DIR='~/.claude-work' claude"`,
    want: [{ aliasName: 'cw', configDir: '~/.claude-work', literal: '~/.claude-work' }] },
  { name: 'path with a space in double quotes', src: `alias cw='CLAUDE_CONFIG_DIR="$HOME/Claude Profiles/work" claude'`,
    want: [{ aliasName: 'cw', configDir: `${HOME}/Claude Profiles/work` }] },
  { name: 'two aliases on one line', src: `alias a='CLAUDE_CONFIG_DIR=~/.claude-a claude' b='CLAUDE_CONFIG_DIR=~/.claude-b claude'`,
    want: [{ aliasName: 'a', configDir: `${HOME}/.claude-a` }, { aliasName: 'b', configDir: `${HOME}/.claude-b` }] },

  // --- export / inline ---
  { name: 'export', src: 'export CLAUDE_CONFIG_DIR=~/.claude-work', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'export single-quoted ~ stays literal', src: `export CLAUDE_CONFIG_DIR='~/.claude-work'`, want: [{ configDir: '~/.claude-work', literal: '~/.claude-work' }] },
  { name: 'export double-quoted $HOME', src: 'export CLAUDE_CONFIG_DIR="$HOME/.claude-work"', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'export single-quoted $HOME stays literal', src: `export CLAUDE_CONFIG_DIR='$HOME/.claude-work'`, want: [{ configDir: '$HOME/.claude-work' }] },
  { name: 'inline assignment before a command', src: 'CLAUDE_CONFIG_DIR=~/.claude-work claude', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'trailing ;', src: 'export CLAUDE_CONFIG_DIR=~/.claude-work;', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'trailing && …', src: 'CLAUDE_CONFIG_DIR=~/.claude-work claude && echo done', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'value ends at | and )', src: '(CLAUDE_CONFIG_DIR=~/.claude-work claude | cat)', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'value ends at &', src: 'CLAUDE_CONFIG_DIR=~/.claude-work claude &', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'trailing slash is kept (different identity)', src: 'export CLAUDE_CONFIG_DIR=~/.claude-work/', want: [{ configDir: `${HOME}/.claude-work/` }] },
  { name: 'env prefix', src: 'env CLAUDE_CONFIG_DIR=/Users/alex/.claude-work claude', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'other variables are not resolved', src: 'export CLAUDE_CONFIG_DIR=$XDG_CONFIG_HOME/claude', want: [] },
  { name: 'command substitution is not resolved', src: 'export CLAUDE_CONFIG_DIR=$(pick-profile)', want: [] },

  // --- comments ---
  { name: 'commented line', src: `# alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'`, want: [] },
  { name: 'indented comment', src: `   # export CLAUDE_CONFIG_DIR=~/.claude-x`, want: [] },
  { name: 'trailing comment is ignored', src: 'export CLAUDE_CONFIG_DIR=~/.claude-work # was ~/.claude-old', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'a # inside a word is not a comment', src: 'export CLAUDE_CONFIG_DIR=/Users/alex/.claude#1', want: [{ configDir: `${HOME}/.claude#1` }] },
  { name: 'mention in an echo is not an assignment', src: 'echo "set CLAUDE_CONFIG_DIR=~/.claude-x to switch"', want: [] },

  // --- functions ---
  { name: 'function body name()', src: 'claude-work() { CLAUDE_CONFIG_DIR=~/.claude-work claude "$@"; }', want: [{ aliasName: 'claude-work', configDir: `${HOME}/.claude-work` }] },
  { name: 'function keyword, multi-line', src: ['function cw {', '  CLAUDE_CONFIG_DIR=~/.claude-work command claude "$@"', '}'].join('\n'),
    want: [{ aliasName: 'cw', configDir: `${HOME}/.claude-work`, line: 2 }] },

  // --- fish ---
  { name: 'fish set -gx', file: FISH, src: 'set -gx CLAUDE_CONFIG_DIR ~/.claude-work', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'fish set -x -g $HOME', file: FISH, src: 'set -x -g CLAUDE_CONFIG_DIR $HOME/.claude-work', want: [{ configDir: `${HOME}/.claude-work` }] },
  { name: 'fish local set (not exported) is ignored', file: FISH, src: 'set -g CLAUDE_CONFIG_DIR ~/.claude-work', want: [] },
  { name: 'fish alias with space', file: FISH, src: `alias claude-work 'env CLAUDE_CONFIG_DIR=/Users/alex/.claude-work claude'`,
    want: [{ aliasName: 'claude-work', configDir: `${HOME}/.claude-work` }] },
  { name: 'fish app-installed alias line', file: FISH, src: `alias claude-client 'env CLAUDE_CONFIG_DIR="$HOME/.claude-client" claude'  # added by MuxCode`,
    want: [{ aliasName: 'claude-client', configDir: `${HOME}/.claude-client` }] },
  { name: 'fish function', file: FISH, src: ['function cw', '  env CLAUDE_CONFIG_DIR=/Users/alex/.claude-work claude $argv', 'end'].join('\n'),
    want: [{ aliasName: 'cw', configDir: `${HOME}/.claude-work`, line: 2 }] },
];

describe('parseRcContent table', () => {
  for (const row of ROWS) {
    it(row.name, () => {
      const file = row.file ?? ZSHRC;
      const hits = parseRcContent(row.src, file, HOME);
      expect(hits.map((h) => ({ aliasName: h.aliasName, configDir: h.configDir }))).toEqual(
        row.want.map((w) => ({ aliasName: w.aliasName, configDir: w.configDir })),
      );
      row.want.forEach((w, i) => {
        expect(hits[i].file).toBe(file);
        if (w.literal !== undefined) expect(hits[i].literal).toBe(w.literal);
        if (w.line !== undefined) expect(hits[i].line).toBe(w.line);
      });
    });
  }
});

describe('parseRcContent details', () => {
  it('reports 1-based lines, raw values and the literal before expansion in a realistic zshrc', () => {
    const src = [
      '# test rc',
      'export PATH="$HOME/.local/bin:$PATH"',
      "alias ll='ls -la'",
      '',
      '# claude profiles',
      "alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'",
      'export CLAUDE_CONFIG_DIR="$HOME/.claude-client"; echo ok',
    ].join('\n');
    const hits = parseRcContent(src, ZSHRC, HOME);
    expect(hits).toEqual([
      { file: ZSHRC, line: 6, aliasName: 'claude-work', rawValue: '~/.claude-work', configDir: `${HOME}/.claude-work`, literal: '~/.claude-work' },
      { file: ZSHRC, line: 7, rawValue: '"$HOME/.claude-client"', configDir: `${HOME}/.claude-client`, literal: '$HOME/.claude-client' },
    ]);
  });

  it('bash and zsh give the same result for the TF 1.1 alias; a trailing slash on home is ignored', () => {
    const line = "alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'";
    expect(parseRcContent(line, BASHRC, `${HOME}/`)).toEqual(parseRcContent(line, ZSHRC, HOME).map((h) => ({ ...h, file: BASHRC })));
  });

  it('returns [] for content without CLAUDE_CONFIG_DIR and for non-strings', () => {
    expect(parseRcContent("alias ll='ls -la'", ZSHRC, HOME)).toEqual([]);
    expect(parseRcContent(undefined as unknown as string, ZSHRC, HOME)).toEqual([]);
  });

  it('survives unbalanced quotes and parentheses', () => {
    expect(() => parseRcContent("alias x='CLAUDE_CONFIG_DIR=~/.claude-x\n(((\n\"", ZSHRC, HOME)).not.toThrow();
  });

  it('here-documents are skipped with correct line numbers; an arithmetic << without a terminator swallows nothing', () => {
    const src = [
      'cat <<EOF',                                                         // 1
      "Don't export CLAUDE_CONFIG_DIR=~/.claude-doc",                       // 2
      'EOF',                                                               // 3
      "alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work claude'",       // 4
      '(( x = 1 << 2 ))',                                                  // 5
      'export CLAUDE_CONFIG_DIR=~/.claude-client',                         // 6
    ].join('\n');
    expect(parseRcContent(src, ZSHRC, HOME).map((x) => [x.line, x.configDir])).toEqual([[4, `${HOME}/.claude-work`], [6, `${HOME}/.claude-client`]]);
    // fish has no here-documents: `<<` is not special there
    expect(parseRcContent('set -gx CLAUDE_CONFIG_DIR ~/.claude-work', FISH, HOME).map((x) => x.configDir)).toEqual([`${HOME}/.claude-work`]);
  });

  it('continued lines keep the line of the assignment', () => {
    const hits = parseRcContent('export \\\n  CLAUDE_CONFIG_DIR=~/.claude-work', ZSHRC, HOME);
    expect(hits.map((h) => h.configDir)).toEqual([`${HOME}/.claude-work`]);
  });

  it('intendedDir expands a literal ~ or $HOME for warnings', () => {
    const [hit] = parseRcContent(`export CLAUDE_CONFIG_DIR='~/.claude-work'`, ZSHRC, HOME);
    expect(hit.configDir).toBe('~/.claude-work');
    expect(intendedDir(hit, HOME)).toBe(`${HOME}/.claude-work`);
    const [abs] = parseRcContent('export CLAUDE_CONFIG_DIR=/opt/claude', ZSHRC, HOME);
    expect(intendedDir(abs, HOME)).toBe('/opt/claude');
  });

  it('RC_FILES are relative to home, in TF 2 order; dialect from the file name', () => {
    expect(RC_FILES).toEqual(['.zshrc', '.zprofile', '.zshenv', '.bashrc', '.bash_profile', '.profile', '.config/fish/config.fish']);
    expect(rcDialect(FISH)).toBe('fish');
    expect(rcDialect(BASHRC)).toBe('bash');
    expect(rcDialect(`${HOME}/.profile`)).toBe('bash');
    expect(rcDialect(ZSHRC)).toBe('zsh');
  });
});
