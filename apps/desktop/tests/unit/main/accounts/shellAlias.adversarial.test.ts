// Adversarial shellAlias cases (ARCHITECTURE §5.14, TF 1.3): a HOME with quotes and spaces, NFD and emoji paths through real shells,
// same-named aliases hidden in multi-alias lines or passing a literal `~`, and renames that would collide. Placeholder paths only.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aliasLine, installShellAlias, previewShellAlias, renameShellAlias } from '../../../../src/main/accounts/shellAlias';
import { makeTempDir, makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

let h: TempHome;
beforeEach(() => { h = makeTempHome(); });
afterEach(() => h.cleanup());

describe('round trip with an awkward HOME', () => {
  for (const [shell, args, rc] of [['/bin/zsh', ['-f'], '.zshrc'], ['/bin/bash', ['--norc', '--noprofile', '-O', 'expand_aliases'], '.bashrc']] as const) {
    it(`${shell}: HOME with a space, quotes and $; NFD and emoji dirs`, async () => {
      if (!existsSync(shell)) return;
      const outer = makeTempDir('muxcode-awkward-');
      try {
        const home = path.join(outer, `Alex's "Home" $dir`);
        mkdirSync(home);
        const bin = path.join(outer, 'bin');
        mkdirSync(bin);
        writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf "%s" "$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
        for (const configDir of [`${home}/.claude-work`, `${home}/Café \u{1F600}/profile`, `${outer}/*glob?[x]`]) {
          const rcFile = path.join(home, rc);
          writeFileSync(rcFile, '');
          await installShellAlias({ aliasName: 'claude-test', configDir, home, shell });
          const script = path.join(outer, 'run.sh');
          writeFileSync(script, `. "$HOME/${rc}"\nclaude-test\n`);
          const out = execFileSync(shell, [...args, script], { encoding: 'utf8', env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: 'en_US.UTF-8' } });
          expect(Buffer.from(out)).toEqual(Buffer.from(configDir));
        }
      } finally {
        rmSync(outer, { recursive: true, force: true });
      }
    });
  }
});

describe('round trip in interactive shells (-i -c reads the rc file itself; history expansion is on)', () => {
  for (const [shell, rc] of [['/bin/zsh', '.zshrc'], ['/bin/bash', '.bashrc'], ['/opt/homebrew/bin/bash', '.bashrc']] as const) {
    it(`${shell} -i -c`, async () => {
      if (!existsSync(shell)) return;
      const home = makeTempDir('muxcode-interactive-');
      try {
        const bin = path.join(home, 'bin');
        mkdirSync(bin);
        writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf "%s" "$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
        for (const configDir of [`${home}/.claude-work`, `${home}/a!b !! $(x) \`y\` 'q' "d" \\e %f ^g`, '/Volumes/x!y']) {
          writeFileSync(path.join(home, rc), '');
          await installShellAlias({ aliasName: 'claude-test', configDir, home, shell });
          const out = execFileSync(shell, ['-i', '-c', 'claude-test'], {
            encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, LANG: 'en_US.UTF-8', TERM: 'dumb' },
          });
          expect(out, configDir).toBe(configDir);
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }
});

describe('existing definitions', () => {
  it('a same-named alias passing a literal ~ is a different profile: install rejects and writes nothing', async () => {
    const rc = h.path('.zshrc');
    const user = `alias claude-work="CLAUDE_CONFIG_DIR='~/.claude-work' claude"\n`;
    writeFileSync(rc, user);
    await expect(installShellAlias({ aliasName: 'claude-work', configDir: h.path('.claude-work'), home: h.home, shell: '/bin/zsh' }))
      .rejects.toThrow(/passes "~\/\.claude-work"/);
    const slash = `alias claude-work='CLAUDE_CONFIG_DIR=$HOME/.claude-work/ claude'\n`;
    writeFileSync(rc, slash);
    await expect(installShellAlias({ aliasName: 'claude-work', configDir: h.path('.claude-work'), home: h.home, shell: '/bin/zsh' }))
      .rejects.toThrow(/different config dir/);
    expect(readFileSync(rc, 'utf8')).toBe(slash);
  });

  it('an alias defined second on a multi-alias line counts as present (preview, install, rename)', async () => {
    const rc = h.path('.zshrc');
    const configDir = h.path('.claude-work');
    const user = `alias ll='ls -la' claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'\n`;
    writeFileSync(rc, user);
    expect((await previewShellAlias({ aliasName: 'claude-work', configDir, home: h.home, shell: '/bin/zsh' })).alreadyPresent).toBe(true);
    expect(await installShellAlias({ aliasName: 'claude-work', configDir, home: h.home, shell: '/bin/zsh' }))
      .toEqual({ name: 'claude-work', file: rc, line: 1, installedByApp: false });
    expect(readFileSync(rc, 'utf8')).toBe(user);

    const client = h.path('.claude-client');
    const from = await installShellAlias({ aliasName: 'claude-client', configDir: client, home: h.home, shell: '/bin/zsh' });
    const before = readFileSync(rc, 'utf8');
    expect(await renameShellAlias({ from, aliasName: 'claude-work', configDir: client, home: h.home, shell: '/bin/zsh' })).toBeNull();
    expect(readFileSync(rc, 'utf8')).toBe(before);
  });

  it('install into an rc file whose last line has no newline keeps that line intact', async () => {
    const rc = h.path('.bashrc');
    writeFileSync(rc, "export PATH=\"$HOME/bin:$PATH\"");
    const configDir = h.path('.claude-ops');
    await installShellAlias({ aliasName: 'claude-ops', configDir, home: h.home, shell: '/bin/bash' });
    expect(readFileSync(rc, 'utf8')).toBe(`export PATH="$HOME/bin:$PATH"\n${aliasLine({ aliasName: 'claude-ops', configDir, home: h.home, kind: 'bash' })}\n`);
  });
});
