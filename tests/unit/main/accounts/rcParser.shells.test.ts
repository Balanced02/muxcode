// Differential test for rcParser (TF 2 step 1b): every snippet is sourced by the real shell (zsh -f, bash --norc) in a temp HOME with a
// stub `claude` that prints the CLAUDE_CONFIG_DIR it received; parseRcContent must report exactly those strings. Placeholder data only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRcContent } from '../../../../src/main/accounts/rcParser';
import { makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

let h: TempHome;
let bin: string;
beforeAll(() => {
  h = makeTempHome();
  bin = h.path('bin');
  mkdirSync(bin, { recursive: true });
  // One marker per call, so a snippet that runs claude while being sourced is visible too.
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf "[%s]\\n" "${CLAUDE_CONFIG_DIR-<unset>}"\n', { mode: 0o755 });
  mkdirSync(h.path('proj'), { recursive: true });
});
afterAll(() => h.cleanup());

/** `run`: the command typed after sourcing (alias/function name, or `claude` for exports). Empty when the snippet runs claude itself. */
type Case = { name: string; src: string; run: string };

const CASES: Case[] = [
  { name: 'alias, ~ in single quotes', src: "alias cw='CLAUDE_CONFIG_DIR=~/.claude-work command claude'", run: 'cw' },
  { name: 'alias, ~ in double quotes', src: 'alias cw="CLAUDE_CONFIG_DIR=~/.claude-work claude"', run: 'cw' },
  { name: 'alias, quoted ~ inside the body', src: `alias cw='CLAUDE_CONFIG_DIR="~/.claude-work" claude'`, run: 'cw' },
  { name: 'alias, $HOME in single quotes', src: "alias cw='CLAUDE_CONFIG_DIR=$HOME/.claude-work claude'", run: 'cw' },
  { name: 'alias, ${HOME} in single quotes', src: "alias cw='CLAUDE_CONFIG_DIR=${HOME}/.claude-work claude'", run: 'cw' },
  { name: 'alias, single-quoted $HOME inside a double-quoted body', src: `alias cw="CLAUDE_CONFIG_DIR='\\$HOME/.claude-work' claude"`, run: 'cw' },
  { name: 'alias, trailing slash', src: "alias cw='CLAUDE_CONFIG_DIR=~/.claude-work/ claude'", run: 'cw' },
  { name: 'alias, ~ then a quoted rest with a space', src: `alias cw='CLAUDE_CONFIG_DIR=~/".claude work" claude'`, run: 'cw' },
  { name: 'alias, env prefix with ~', src: "alias cw='env CLAUDE_CONFIG_DIR=~/.claude-work claude'", run: 'cw' },
  { name: 'alias, env prefix with $HOME', src: "alias cw='env CLAUDE_CONFIG_DIR=$HOME/.claude-work claude'", run: 'cw' },
  { name: 'alias, --', src: "alias -- cw='CLAUDE_CONFIG_DIR=~/.claude-work claude'", run: 'cw' },
  { name: 'alias with a trailing comment', src: "alias cw='CLAUDE_CONFIG_DIR=~/.claude-work claude'  # note ~/.claude-old", run: 'cw' },
  { name: 'alias, cd first then the assignment', src: "alias cw='cd ~/proj && CLAUDE_CONFIG_DIR=~/.claude-work claude'", run: 'cw' },
  { name: 'alias, unquoted body with an escaped space', src: 'alias cw=CLAUDE_CONFIG_DIR=~/.claude-work\\ claude', run: 'cw' },
  { name: 'guarded alias', src: "[ -n \"$HOME\" ] && alias cw='CLAUDE_CONFIG_DIR=$HOME/.claude-work claude'", run: 'cw' },
  { name: 'export ~', src: 'export CLAUDE_CONFIG_DIR=~/.claude-work', run: 'claude' },
  { name: 'export "~"', src: 'export CLAUDE_CONFIG_DIR="~/.claude-work"', run: 'claude' },
  { name: 'export escaped ~', src: 'export CLAUDE_CONFIG_DIR=\\~/.claude-work', run: 'claude' },
  { name: 'export ${HOME} in double quotes + trailing comment', src: 'export CLAUDE_CONFIG_DIR="${HOME}/.claude-work" # work', run: 'claude' },
  { name: 'export $HOME with a quoted rest', src: 'export CLAUDE_CONFIG_DIR=$HOME"/.claude work"', run: 'claude' },
  { name: 'export ; on one line', src: 'export CLAUDE_CONFIG_DIR=$HOME/.claude-work; export OTHER=1', run: 'claude' },
  { name: 'assignment then export', src: 'CLAUDE_CONFIG_DIR=$HOME/.claude-work\nexport CLAUDE_CONFIG_DIR', run: 'claude' },
  { name: 'typeset -x', src: 'typeset -x CLAUDE_CONFIG_DIR=~/.claude-work', run: 'claude' },
  { name: 'if block', src: 'if true; then\n  export CLAUDE_CONFIG_DIR=$HOME/.claude-work\nfi', run: 'claude' },
  { name: 'inline assignment runs claude', src: 'CLAUDE_CONFIG_DIR=~/.claude-work claude', run: '' },
  { name: 'inline assignment with && after', src: 'CLAUDE_CONFIG_DIR=~/.claude-work claude && true', run: '' },
  { name: 'function name()', src: 'cw() { CLAUDE_CONFIG_DIR=~/.claude-work claude "$@"; }', run: 'cw' },
  { name: 'function keyword with ()', src: 'function cw() {\n  CLAUDE_CONFIG_DIR="$HOME/.claude-work" \\\n    command claude "$@"\n}', run: 'cw' },
  { name: 'two aliases on one line', src: "alias ca='CLAUDE_CONFIG_DIR=~/.claude-a claude' cb='CLAUDE_CONFIG_DIR=~/.claude-b claude'", run: 'ca; cb' },
  // adversarial: text that only looks like code, and quotes that must not swallow later lines
  { name: 'heredoc body is not code (and its apostrophe does not swallow the alias after it)',
    src: "cat >/dev/null <<EOF\nDon't export CLAUDE_CONFIG_DIR=~/.claude-heredoc\nEOF\nalias cw='CLAUDE_CONFIG_DIR=~/.claude-work claude'", run: 'cw' },
  { name: 'quoted heredoc delimiter with <<-',
    src: "if true; then\n\tcat >/dev/null <<-'END'\n\texport CLAUDE_CONFIG_DIR=~/.claude-heredoc\n\tEND\nfi\nexport CLAUDE_CONFIG_DIR=$HOME/.claude-after", run: 'claude' },
  { name: 'here-string is a single word', src: "cat >/dev/null <<< 'CLAUDE_CONFIG_DIR=~/.claude-x'\nexport CLAUDE_CONFIG_DIR=~/.claude-y", run: 'claude' },
  { name: 'comment with an apostrophe before the alias', src: "# don't forget\nalias cw='CLAUDE_CONFIG_DIR=~/.claude-work claude'", run: 'cw' },
  { name: 'mention in echo / printf', src: 'echo CLAUDE_CONFIG_DIR=~/.claude-x\nprintf "%s\\n" "CLAUDE_CONFIG_DIR=$HOME/.claude-y"', run: '' },
  { name: 'case arm', src: 'case x in\n  x) export CLAUDE_CONFIG_DIR=$HOME/.claude-case;;\nesac', run: 'claude' },
  { name: 'subshell alias body', src: "alias cw='(CLAUDE_CONFIG_DIR=~/.claude-work claude)'", run: 'cw' },
  { name: 'arithmetic and parameter expansion with # before the alias', src: "n=$((1 + 2)); s=${HOME#/}; t=\"${s%%/*}\"\nalias cw='CLAUDE_CONFIG_DIR=~/.claude-work claude'", run: 'cw' },
];

const SHELLS = [
  { shell: '/bin/zsh', args: ['-f'], rc: '.zshrc' },
  { shell: '/bin/bash', args: ['--norc', '--noprofile', '-O', 'expand_aliases'], rc: '.bashrc' },
  { shell: '/opt/homebrew/bin/bash', args: ['--norc', '--noprofile', '-O', 'expand_aliases'], rc: '.bashrc' },
].filter((s) => existsSync(s.shell));

function runInShell(shell: { shell: string; args: string[] }, c: Case): string[] {
  const script = h.path('run.sh');
  writeFileSync(script, `${c.src}\n${c.run}\n`);
  const out = execFileSync(shell.shell, [...shell.args, script], {
    encoding: 'utf8', cwd: h.home, env: { HOME: h.home, PATH: `${bin}:/usr/bin:/bin`, LANG: 'en_US.UTF-8' },
  });
  return [...out.matchAll(/^\[(.*)\]$/gm)].map((m) => m[1]).filter((v) => v !== '<unset>');
}

describe.each(SHELLS)('rcParser agrees with $shell', (shell) => {
  for (const c of CASES) {
    it(c.name, () => {
      const passed = runInShell(shell, c);
      const hits = parseRcContent(`${c.src}\n`, h.path(shell.rc), h.home);
      expect(hits.map((x) => x.configDir)).toEqual(passed);
    });
  }
});
