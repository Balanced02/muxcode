// shellAlias (ARCHITECTURE §5.14): exact lines, escaping round trip in real zsh/bash (temp HOME, no rc files, stub `claude`),
// idempotent install, rename of app-added lines only, fish syntax, file mode and symlinks preserved.
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, lstatSync, writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aliasLine, APP_ALIAS_MARKER, findAliasLines, installShellAlias, previewShellAlias, rcFileFor, renameShellAlias, shellKind,
} from '../../../../src/main/accounts/shellAlias';
import { parseRcContent } from '../../../../src/main/accounts/rcParser';
import { makeTempHome, type TempHome } from '../../../fixtures/home.mjs';

let h: TempHome;
beforeEach(() => { h = makeTempHome(); });
afterEach(() => h.cleanup());

describe('lines', () => {
  it('exact zsh/bash and fish lines under home', () => {
    const configDir = `${h.home}/.claude-work`;
    expect(aliasLine({ aliasName: 'claude-work', configDir, home: h.home, kind: 'zsh' }))
      .toBe(`alias claude-work='CLAUDE_CONFIG_DIR="$HOME/.claude-work" command claude'  ${APP_ALIAS_MARKER}`);
    expect(aliasLine({ aliasName: 'claude-work', configDir, home: `${h.home}/`, kind: 'bash' }))
      .toBe(`alias claude-work='CLAUDE_CONFIG_DIR="$HOME/.claude-work" command claude'  # added by MuxCode`);
    expect(aliasLine({ aliasName: 'claude-work', configDir, home: h.home, kind: 'fish' }))
      .toBe(`alias claude-work 'env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude'  # added by MuxCode`);
  });

  it('outside home the exact path is written; escaping for both layers', () => {
    expect(aliasLine({ aliasName: 'claude-ops', configDir: '/Volumes/Work/claude ops', home: h.home, kind: 'zsh' }))
      .toBe(`alias claude-ops='CLAUDE_CONFIG_DIR="/Volumes/Work/claude ops" command claude'  # added by MuxCode`);
    expect(aliasLine({ aliasName: 'x', configDir: `/v/a'b"c$d\\e\`f`, home: h.home, kind: 'zsh' }))
      .toBe(`alias x='CLAUDE_CONFIG_DIR="/v/a'\\''b\\"c\\$d\\\\e\\\`f" command claude'  # added by MuxCode`);
    expect(aliasLine({ aliasName: 'x', configDir: `/v/a'b"c$d\\e`, home: h.home, kind: 'fish' }))
      .toBe(`alias x 'env CLAUDE_CONFIG_DIR="/v/a\\'b\\\\"c\\\\$d\\\\\\\\e" claude'  # added by MuxCode`);
  });

  it('rejects bad aliases and unusable dirs', () => {
    expect(() => aliasLine({ aliasName: 'Claude Work', configDir: '/x', home: h.home, kind: 'zsh' })).toThrow();
    expect(() => aliasLine({ aliasName: 'cw', configDir: '~/.claude-work', home: h.home, kind: 'zsh' })).toThrow();
    expect(() => aliasLine({ aliasName: 'cw', configDir: '/x\ny', home: h.home, kind: 'zsh' })).toThrow();
  });

  it('shellKind and rc files', () => {
    expect(shellKind('/bin/zsh')).toBe('zsh');
    expect(shellKind('/opt/homebrew/bin/fish')).toBe('fish');
    expect(shellKind('-bash')).toBe('bash');
    expect(shellKind('/bin/tcsh')).toBe('zsh');
    expect(shellKind(undefined)).toBe('zsh');
    expect(rcFileFor('zsh', '/Users/alex')).toBe('/Users/alex/.zshrc');
    expect(rcFileFor('bash', '/Users/alex')).toBe('/Users/alex/.bashrc');
    expect(rcFileFor('fish', '/Users/alex')).toBe('/Users/alex/.config/fish/config.fish');
  });

  it('the app line is understood by rcParser (same config dir back)', () => {
    const configDir = `${h.home}/Claude Profiles/it's "$odd" \\dir`;
    for (const [kind, file] of [['zsh', '.zshrc'], ['fish', '.config/fish/config.fish']] as const) {
      const line = aliasLine({ aliasName: 'claude-odd', configDir, home: h.home, kind });
      const hits = parseRcContent(`${line}\n`, path.join(h.home, file), h.home);
      expect(hits.map((x) => [x.aliasName, x.configDir])).toEqual([['claude-odd', configDir]]);
    }
  });

  it('findAliasLines: alias, fish alias, functions; comments and prefixes do not count', () => {
    const content = [
      `# alias claude-work='x'`,
      `alias claude-workx='x'`,
      `alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'`,
      `alias claude-work 'env CLAUDE_CONFIG_DIR=/x claude'  ${APP_ALIAS_MARKER}`,
      'claude-work() { claude; }',
      'function claude-work {',
      '}',
    ].join('\n');
    expect(findAliasLines(content, 'claude-work')).toEqual([
      { line: 3, text: `alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'`, installedByApp: false },
      { line: 4, text: `alias claude-work 'env CLAUDE_CONFIG_DIR=/x claude'  ${APP_ALIAS_MARKER}`, installedByApp: true },
      { line: 5, text: 'claude-work() { claude; }', installedByApp: false },
      { line: 6, text: 'function claude-work {', installedByApp: false },
    ]);
  });
});

function which(bin: string): string | null {
  try {
    return execFileSync('/usr/bin/which', [bin], { encoding: 'utf8' }).trim() || null;
  } catch {
    return null;
  }
}

describe('round trip in real shells (zsh -f, bash --norc)', () => {
  const dirs = (home: string) => [
    `${home}/.claude-work`,
    `${home}/Claude Profiles/it's a "$weird" \\back\`tick\` dir`,
    '/Volumes/Other Disk/claude $x',
  ];

  for (const [shell, args, rc] of [['/bin/zsh', ['-f'], '.zshrc'], ['/bin/bash', ['--norc', '--noprofile', '-O', 'expand_aliases'], '.bashrc']] as const) {
    it(`${shell} passes the byte-identical CLAUDE_CONFIG_DIR`, async () => {
      if (!existsSync(shell)) return;
      const bin = h.path('bin');
      mkdirSync(bin, { recursive: true });
      writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf "%s" "$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
      for (const configDir of dirs(h.home)) {
        const kind = shellKind(shell);
        writeFileSync(h.path(rc), '');
        await installShellAlias({ aliasName: 'claude-test', configDir, home: h.home, shell });
        expect(readFileSync(h.path(rc), 'utf8')).toBe(`${aliasLine({ aliasName: 'claude-test', configDir, home: h.home, kind })}\n`);
        const script = h.path('run.sh');
        writeFileSync(script, `. "$HOME/${rc}"\nclaude-test\n`);
        const out = execFileSync(shell, [...args, script], {
          encoding: 'utf8', env: { HOME: h.home, PATH: `${bin}:/usr/bin:/bin`, LANG: 'en_US.UTF-8' },
        });
        expect(out).toBe(configDir);
      }
    });
  }

  it('fish (when installed) passes the same string', async () => {
    const fish = which('fish');
    if (!fish) return;
    const bin = h.path('bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nprintf "%s" "$CLAUDE_CONFIG_DIR"\n', { mode: 0o755 });
    for (const configDir of dirs(h.home)) {
      const rc = h.path('.config/fish/config.fish');
      mkdirSync(path.dirname(rc), { recursive: true });
      writeFileSync(rc, '');
      await installShellAlias({ aliasName: 'claude-test', configDir, home: h.home, shell: fish });
      const out = execFileSync(fish, ['--no-config', '-c', `source ${rc}; claude-test`], {
        encoding: 'utf8', env: { HOME: h.home, PATH: `${bin}:/usr/bin:/bin`, LANG: 'en_US.UTF-8' },
      });
      expect(out).toBe(configDir);
    }
  });
});

describe('preview / install', () => {
  it('preview does not write; alreadyPresent reflects any origin', async () => {
    const configDir = h.path('.claude-work');
    const p = await previewShellAlias({ aliasName: 'claude-work', configDir, home: h.home, shell: '/bin/zsh' });
    expect(p).toEqual({ aliasName: 'claude-work', file: h.path('.zshrc'), alreadyPresent: false,
      line: `alias claude-work='CLAUDE_CONFIG_DIR="$HOME/.claude-work" command claude'  # added by MuxCode` });
    expect(existsSync(h.path('.zshrc'))).toBe(false);
    writeFileSync(h.path('.zshrc'), "alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'\n");
    expect((await previewShellAlias({ aliasName: 'claude-work', configDir, home: h.home })).alreadyPresent).toBe(true);
  });

  it('creates a missing rc file (and the fish config dir) with 0644', async () => {
    const info = await installShellAlias({ aliasName: 'claude-work', configDir: h.path('.claude-work'), home: h.home, shell: '/usr/local/bin/fish' });
    const rc = h.path('.config/fish/config.fish');
    expect(info).toEqual({ name: 'claude-work', file: rc, line: 1, installedByApp: true });
    expect(readFileSync(rc, 'utf8')).toBe(`alias claude-work 'env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude'  # added by MuxCode\n`);
    expect(statSync(rc).mode & 0o777).toBe(0o644);
  });

  it('appends after a file without a final newline, keeps every user line and the file mode; idempotent', async () => {
    const rc = h.path('.zshrc');
    const user = ['# my zshrc', 'export PATH="$HOME/bin:$PATH"', "alias ll='ls -la'"].join('\n');
    writeFileSync(rc, user);
    chmodSync(rc, 0o600);
    const configDir = h.path('.claude-client');
    const info = await installShellAlias({ aliasName: 'claude-client', configDir, home: h.home, shell: '/bin/zsh' });
    expect(info).toEqual({ name: 'claude-client', file: rc, line: 4, installedByApp: true });
    const after = readFileSync(rc, 'utf8');
    expect(after).toBe(`${user}\n${aliasLine({ aliasName: 'claude-client', configDir, home: h.home, kind: 'zsh' })}\n`);
    expect(statSync(rc).mode & 0o777).toBe(0o600);
    const again = await installShellAlias({ aliasName: 'claude-client', configDir, home: h.home, shell: '/bin/zsh' });
    expect(again).toEqual(info);
    expect(readFileSync(rc, 'utf8')).toBe(after);
  });

  it('an existing user alias with the same dir is returned as is; one for another dir rejects; nothing is written', async () => {
    const rc = h.path('.zshrc');
    const user = "alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'\n";
    writeFileSync(rc, user);
    expect(await installShellAlias({ aliasName: 'claude-work', configDir: h.path('.claude-work'), home: h.home, shell: '/bin/zsh' }))
      .toEqual({ name: 'claude-work', file: rc, line: 1, installedByApp: false });
    await expect(installShellAlias({ aliasName: 'claude-work', configDir: h.path('.claude-other'), home: h.home, shell: '/bin/zsh' })).rejects.toThrow(/different config dir/);
    expect(readFileSync(rc, 'utf8')).toBe(user);
  });

  it('appends through a symlinked rc file (dotfiles) without replacing the link', async () => {
    mkdirSync(h.path('dotfiles'));
    writeFileSync(h.path('dotfiles/zshrc'), '# dotfiles\n');
    symlinkSync(h.path('dotfiles/zshrc'), h.path('.zshrc'));
    await installShellAlias({ aliasName: 'claude-work', configDir: h.path('.claude-work'), home: h.home });
    expect(lstatSync(h.path('.zshrc')).isSymbolicLink()).toBe(true);
    expect(readFileSync(h.path('dotfiles/zshrc'), 'utf8')).toContain('alias claude-work=');
  });
});

describe('renameShellAlias', () => {
  it('rewrites only the app-added line, keeps mode, CRLF neighbours and the symlink', async () => {
    mkdirSync(h.path('dotfiles'));
    const real = h.path('dotfiles/zshrc');
    writeFileSync(real, "# mine\r\nalias ll='ls -la'\n");
    chmodSync(real, 0o640);
    symlinkSync(real, h.path('.zshrc'));
    const configDir = h.path('.claude-client');
    const from = await installShellAlias({ aliasName: 'claude-client', configDir, home: h.home, shell: '/bin/zsh' });
    writeFileSync(real, `${readFileSync(real, 'utf8')}echo after\n`);
    const renamed = await renameShellAlias({ from, aliasName: 'claude-acme', configDir, home: h.home, shell: '/bin/zsh' });
    expect(renamed).toEqual({ ...from, name: 'claude-acme' });
    expect(readFileSync(real, 'utf8')).toBe(
      `# mine\r\nalias ll='ls -la'\n${aliasLine({ aliasName: 'claude-acme', configDir, home: h.home, kind: 'zsh' })}\necho after\n`,
    );
    expect(statSync(real).mode & 0o777).toBe(0o640);
    expect(lstatSync(h.path('.zshrc')).isSymbolicLink()).toBe(true);
  });

  it('fish lines stay fish lines', async () => {
    const configDir = h.path('.claude-work');
    const from = await installShellAlias({ aliasName: 'claude-work', configDir, home: h.home, shell: '/usr/bin/fish' });
    const renamed = await renameShellAlias({ from, aliasName: 'claude-ops', configDir, home: h.home, shell: '/bin/zsh' });
    expect(renamed?.name).toBe('claude-ops');
    expect(readFileSync(from.file, 'utf8')).toBe(`alias claude-ops 'env CLAUDE_CONFIG_DIR="$HOME/.claude-work" claude'  # added by MuxCode\n`);
  });

  it('never touches user lines: not app-added, marker removed, line moved, name taken, file missing', async () => {
    const rc = h.path('.zshrc');
    const configDir = h.path('.claude-work');
    const userLine = "alias claude-work='CLAUDE_CONFIG_DIR=~/.claude-work command claude'";
    writeFileSync(rc, `${userLine}\n`);
    const deps = { configDir, home: h.home, shell: '/bin/zsh' };
    expect(await renameShellAlias({ ...deps, from: { name: 'claude-work', file: rc, line: 1, installedByApp: false }, aliasName: 'x' })).toBeNull();
    // Marked as app-added in accounts.json, but the line on disk has no marker (the user edited it).
    expect(await renameShellAlias({ ...deps, from: { name: 'claude-work', file: rc, line: 1, installedByApp: true }, aliasName: 'x' })).toBeNull();
    expect(readFileSync(rc, 'utf8')).toBe(`${userLine}\n`);

    writeFileSync(rc, '');
    const from = await installShellAlias({ aliasName: 'claude-client', ...deps });
    writeFileSync(rc, `# inserted above\n${readFileSync(rc, 'utf8')}`);
    expect(await renameShellAlias({ ...deps, from, aliasName: 'claude-x' })).toBeNull();

    writeFileSync(rc, `${aliasLine({ aliasName: 'claude-client', configDir, home: h.home, kind: 'zsh' })}\nalias claude-x='echo mine'\n`);
    const before = readFileSync(rc, 'utf8');
    expect(await renameShellAlias({ ...deps, from: { name: 'claude-client', file: rc, line: 1, installedByApp: true }, aliasName: 'claude-x' })).toBeNull();
    expect(readFileSync(rc, 'utf8')).toBe(before);

    expect(await renameShellAlias({ ...deps, from: { name: 'a', file: h.path('.nope'), line: 1, installedByApp: true }, aliasName: 'b' })).toBeNull();
  });

  it('never rewrites an rc file that is not valid UTF-8: every byte stays as it was (a decode would turn them into U+FFFD)', async () => {
    const rc = h.path('.zshrc');
    const configDir = h.path('.claude-work');
    const from = await installShellAlias({ aliasName: 'claude-work', configDir, home: h.home, shell: '/bin/zsh' });
    // A Latin-1 comment ("café" saved as ISO-8859-1) above the app line, and a Latin-1 prompt string below it.
    const latin1 = Buffer.concat([
      Buffer.from('# caf', 'latin1'), Buffer.from([0xe9]), Buffer.from('\n', 'latin1'),
      readFileSync(rc),
      Buffer.from("PROMPT='r", 'latin1'), Buffer.from([0xe9]), Buffer.from("sum\u00e9 %# '\n", 'latin1'),
    ]);
    writeFileSync(rc, latin1);
    const moved = { ...from, line: from.line + 1 };
    expect(await renameShellAlias({ from: moved, aliasName: 'claude-acme', configDir, home: h.home, shell: '/bin/zsh' })).toBeNull();
    expect(readFileSync(rc).equals(latin1)).toBe(true);

    // The same file in UTF-8 is renamed, and only the app line changes.
    const utf8 = Buffer.from(latin1.toString('latin1'), 'utf8');
    writeFileSync(rc, utf8);
    const renamed = await renameShellAlias({ from: moved, aliasName: 'claude-acme', configDir, home: h.home, shell: '/bin/zsh' });
    expect(renamed).toEqual({ ...moved, name: 'claude-acme' });
    const expected = utf8.toString('utf8').split('\n');
    expected[moved.line - 1] = aliasLine({ aliasName: 'claude-acme', configDir, home: h.home, kind: 'zsh' });
    expect(readFileSync(rc).equals(Buffer.from(expected.join('\n'), 'utf8'))).toBe(true);
  });

  it('never rewrites a hard-linked rc file (the atomic replace would split the link)', async () => {
    mkdirSync(h.path('dotfiles'));
    const configDir = h.path('.claude-work');
    const from = await installShellAlias({ aliasName: 'claude-work', configDir, home: h.home, shell: '/bin/zsh' });
    linkSync(from.file, h.path('dotfiles/zshrc'));
    const before = readFileSync(from.file);
    expect(await renameShellAlias({ from, aliasName: 'claude-acme', configDir, home: h.home, shell: '/bin/zsh' })).toBeNull();
    expect(readFileSync(from.file).equals(before)).toBe(true);
    expect(statSync(from.file).ino).toBe(statSync(h.path('dotfiles/zshrc')).ino);
  });

  it('uses injected readFile / writeFile', async () => {
    const files = new Map<string, string>([['/Users/alex/.zshrc', `x\n${aliasLine({ aliasName: 'claude-a', configDir: '/Users/alex/.claude-a', home: '/Users/alex', kind: 'zsh' })}\n`]]);
    const r = await renameShellAlias({
      from: { name: 'claude-a', file: '/Users/alex/.zshrc', line: 2, installedByApp: true }, aliasName: 'claude-b', configDir: '/Users/alex/.claude-a',
      home: '/Users/alex', readFile: async (p) => files.get(p) ?? null, writeFile: async (p, t) => { files.set(p, t); },
    });
    expect(r?.name).toBe('claude-b');
    expect(files.get('/Users/alex/.zshrc')).toContain(`alias claude-b='CLAUDE_CONFIG_DIR="$HOME/.claude-a" command claude'`);
  });
});
