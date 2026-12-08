// scripts/check-privacy.mjs is the last gate before this repo is published, so it gets its own tests.
// Each case builds a throwaway "repo": a temp directory with a copy of the script under scripts/, so the script's
// own root (derived from import.meta.url) is the fixture and never this checkout. Git cases init a scratch
// repository in the temp directory; this repo's own history is never touched.
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../../../../../scripts/check-privacy.mjs', import.meta.url));

// Every fixture that has to trip a rule is assembled at run time. check-privacy scans this file too, and a literal
// key, UUID, address or home path in here would make the repo's own check fail.
const TERM = 'quaggamire'; // stands in for a real denylist entry
const REAL_KEY = ['sk', 'ant', 'api03', 'W'.repeat(28)].join('-');
const FAKE_KEY = ['sk', 'ant', 'api03', 'FakeKeyValue', 'W'.repeat(12)].join('-');
const REAL_XAI_KEY = ['xai', 'Q'.repeat(30) + 'r7'.repeat(10)].join('-');
const FAKE_XAI_KEY = ['xai', `FakeKeyValue${'Q'.repeat(20)}`].join('-');
const REAL_UUID = ['7f3c9a12', 'b4d5', '4e6f', '9a2b', 'c1d2e3f40506'].join('-');
const FIXTURE_UUID = ['00000000', '0000', '4000', '8000', '000000000001'].join('-');
const CLIENT_ID = ['9d1c250a', 'e61b', '44d9', '88ed', '5944d1962f5e'].join('-'); // public OAuth client id
const NOREPLY_EMAIL = ['maintainer', 'users.noreply.github.com'].join('@');
const WEB_FLOW_EMAIL = ['noreply', 'github.com'].join('@'); // GitHub's committer on web-UI merges
// Built at run time so the literal address is not in this file: the check would (rightly) flag it, and no real address belongs here.
const PERSONAL_EMAIL = ['someone.real', 'mail.invalid'].join('@');
const LOWER_HOME = ['/users', 'bob', 'notes.txt'].join('/');
// A Windows home path the way a glTF JSON chunk holds it: each backslash written as the two-character escape \\.
const WINDOWS_HOME_IN_JSON = ['C:', 'Users', 'bob', 'wood.png'].join('\\\\');

const dirs: string[] = [];

/**
 * A glTF binary (glTF 2.0 §4.4): the 12-byte header, the JSON chunk padded with spaces to 4 bytes, and a BIN chunk
 * when `bin` is given. `json` is the chunk's text as written, so a test can hand it escapes an exporter would write.
 */
function glb(json: string, bin?: Buffer): Buffer {
  const chunk = (data: Buffer, type: number, pad: number) => {
    const body = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, pad)]);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, body]);
  };
  const chunks = [chunk(Buffer.from(json, 'utf8'), 0x4e4f534a, 0x20)];
  if (bin) chunks.push(chunk(bin, 0x004e4942, 0));
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + chunks.reduce((n, c) => n + c.length, 0), 8);
  return Buffer.concat([header, ...chunks]);
}
const gltfJson = (nodeName: string, extra = '') =>
  `{"asset":{"version":"2.0","generator":"fixture"},"nodes":[{"name":"${nodeName}"}]${extra}}`;

afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
});

/** A temp directory holding a copy of the script plus the given files. `.personal-denylist` is written unless null. */
async function fixture(
  files: Record<string, string | Buffer>,
  denylist: string | null = `${TERM}\n`,
  prefix = 'muxcode-privacy-',
): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  await mkdir(path.join(dir, 'scripts'), { recursive: true });
  await copyFile(SCRIPT, path.join(dir, 'scripts', 'check-privacy.mjs'));
  if (denylist !== null) await writeFile(path.join(dir, '.personal-denylist'), denylist);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content);
  }
  return dir;
}

// Identity variables override a repository's own user.name/user.email (CI sets them for the other suites' scratch commits), so
// these tests drop them: each scratch repo commits under exactly the identity its case configures.
const GIT_IDENTITY_VARS = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL'];

function env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const inherited = { ...process.env };
  for (const name of GIT_IDENTITY_VARS) delete inherited[name];
  // /dev/null for both config files: no scratch repo may pick up the developer's global git identity.
  return { ...inherited, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...extra };
}

function run(dir: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}): { status: number; out: string } {
  const res = spawnSync(process.execPath, [path.join(dir, 'scripts', 'check-privacy.mjs'), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: env(extra),
  });
  return { status: res.status ?? -1, out: `${res.stdout}${res.stderr}` };
}

function git(dir: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): void {
  const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: env(extraEnv) });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
}

function scratchRepo(dir: string, { name = 'Fixture Author', email = 'author@example.com' } = {}): void {
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', name]);
  git(dir, ['config', 'user.email', email]);
  git(dir, ['config', 'commit.gpgsign', 'false']);
}

function commitAll(dir: string, message: string): void {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message]);
}

describe('the denylist file', () => {
  it('fails loudly when it is missing rather than reporting a clean run', async () => {
    const dir = await fixture({ 'README.md': 'nothing to see\n' }, null);
    const { status, out } = run(dir);
    expect(status).toBe(2);
    expect(out).toMatch(/denylist/i);
    expect(out).not.toMatch(/clean/);
  });

  it('runs the generic rules only when the missing denylist is acknowledged', async () => {
    const dir = await fixture({ 'README.md': 'nothing to see\n' }, null);
    const clean = run(dir, ['--allow-missing-denylist']);
    expect(clean.status).toBe(0);
    expect(clean.out).toMatch(/generic rules only/);

    const leaky = await fixture({ 'README.md': `contact ${NOREPLY_EMAIL}\n` }, null);
    expect(run(leaky, ['--allow-missing-denylist']).status).toBe(1);
  });

  it('reads MUXCODE_DENYLIST_FILE instead of the default path', async () => {
    const dir = await fixture({ 'notes.md': `the ${TERM} project\n` }, null);
    const list = path.join(dir, 'elsewhere.txt');
    await writeFile(list, `# comment\n\n${TERM}\n`);
    expect(run(dir).status).toBe(2); // no denylist at the default path
    const { status, out } = run(dir, [], { MUXCODE_DENYLIST_FILE: list });
    expect(status).toBe(1);
    expect(out).toContain('[denylist]');
  });
});

describe('the rules', () => {
  it('catches a denylist term in a file or directory name, and never echoes the term', async () => {
    const dir = await fixture({ [`docs/${TERM}-notes/readme.md`]: 'clean prose\n' });
    const { status, out } = run(dir);
    expect(status).toBe(1);
    expect(out).toContain('(name)');
    expect(out).toContain('[denylist]');
    expect(out).not.toContain(TERM);
  });

  it('passes a self-labelled fake credential and fails a real-shaped one', async () => {
    const ok = await fixture({ 'tests/fake.ts': `const key = '${FAKE_KEY}';\n` });
    expect(run(ok).status).toBe(0);

    const bad = await fixture({ 'src/config.ts': `const key = '${REAL_KEY}';\n` });
    const { status, out } = run(bad);
    expect(status).toBe(1);
    expect(out).toContain('[secret] anthropic key');
    expect(out).not.toContain(REAL_KEY);
  });

  it('fails a real-shaped xAI key, passes a self-labelled fake one and the package name', async () => {
    const ok = await fixture({ 'tests/fake.ts': `const key = '${FAKE_XAI_KEY}';\nconst pkg = '@xai-official/grok';\n` });
    expect(run(ok).status).toBe(0);

    const bad = await fixture({ 'src/config.ts': `const key = '${REAL_XAI_KEY}';\n` });
    const { status, out } = run(bad);
    expect(status).toBe(1);
    expect(out).toContain('[secret] xai key');
    expect(out).not.toContain(REAL_XAI_KEY);
  });

  it('catches a real-looking UUID but allows the fixtures and the public client id', async () => {
    const ok = await fixture({ 'src/ids.ts': `export const a = '${FIXTURE_UUID}';\nexport const b = '${CLIENT_ID}';\n` });
    expect(run(ok).status).toBe(0);

    const bad = await fixture({ 'src/ids.ts': `export const session = '${REAL_UUID}';\n` });
    const { status, out } = run(bad);
    expect(status).toBe(1);
    expect(out).toContain('[uuid]');
    expect(out).not.toContain(REAL_UUID);
  });

  it('rejects a users.noreply.github.com address and accepts the placeholder domains', async () => {
    const ok = await fixture({ 'docs/x.md': 'write to alex@example.com or support@anthropic.com\n' });
    expect(run(ok).status).toBe(0);

    const bad = await fixture({ 'docs/x.md': `author ${NOREPLY_EMAIL}\n` });
    const { status, out } = run(bad);
    expect(status).toBe(1);
    expect(out).toContain('[email]');
    expect(out).not.toContain(NOREPLY_EMAIL);
  });

  it('reads an @mention after a string escape as a mention, not an email', async () => {
    const ok = await fixture({ 'src/x.test.ts': "send('look\\n\\n@missing.png');\n" });
    expect(run(ok).status).toBe(0);
  });

  it('matches home paths whatever their case, and leaves import paths alone', async () => {
    const ok = await fixture({
      'src/App.tsx': "import { HomeView } from './components/home/HomeView';\nconst h = '/Users/alex/code';\n",
    });
    expect(run(ok).status).toBe(0);

    const bad = await fixture({ 'docs/x.md': `see ${LOWER_HOME}\n` });
    const { status, out } = run(bad);
    expect(status).toBe(1);
    expect(out).toContain('[home path]');
    expect(out).not.toContain('bob');
  });
});

describe('where it runs', () => {
  it('scans a checkout whose path contains a space', async () => {
    const dir = await fixture({ 'docs/x.md': `the ${TERM} project\n` }, `${TERM}\n`, 'muxcode privacy ');
    expect(path.basename(dir)).toContain(' ');
    const { status, out } = run(dir);
    expect(status).toBe(1); // and not a crash on the percent-encoded form of the path
    expect(out).toContain('[denylist]');
  });
});

describe('what the scan leaves out', () => {
  it('reports every skipped path with its reason', async () => {
    const dir = await fixture({
      'assets/logo.icns': 'icon\0binary\n',
      'designs/exports/frame.txt': `${TERM} would be ignored here\n`,
    });
    const { status, out } = run(dir);
    expect(status).toBe(0);
    expect(out).toMatch(/skipped 3 path\(s\)/); // the icon, designs/exports, and the denylist itself
    expect(out).toContain('binary (NUL byte)');
    expect(out).toContain('excluded path');
  });
});

describe('glTF binaries', () => {
  it('scans a .glb through its JSON chunk instead of skipping it as binary', async () => {
    const ok = await fixture({ 'assets/desk.glb': glb(gltfJson('Desk'), Buffer.alloc(64)) });
    const clean = run(ok);
    expect(clean.status).toBe(0);
    expect(clean.out).not.toContain('desk.glb'); // neither skipped nor a finding

    const bad = await fixture({ 'assets/desk.glb': glb(gltfJson(`${TERM} desk`), Buffer.alloc(64)) });
    const { status, out } = run(bad);
    expect(status).toBe(1);
    expect(out).toContain('assets/desk.glb (glTF JSON)');
    expect(out).toContain('[denylist]');
    expect(out).not.toContain(TERM);
  });

  it('decodes the JSON strings, so an escaped name or a Windows path cannot slip past', async () => {
    // Blender's exporter writes JSON with Python's default ensure_ascii: a non-ASCII name arrives as \u escapes. The
    // term below is written with its first letter escaped, as such a name would be; the raw text never contains it.
    const escaped = `\\u${TERM.charCodeAt(0).toString(16).padStart(4, '0')}${TERM.slice(1)}`;
    const dir = await fixture({ 'assets/desk.glb': glb(gltfJson(escaped)) });
    const { status, out } = run(dir);
    expect(status).toBe(1);
    expect(out).toContain('[denylist]');

    const win = await fixture({ 'assets/desk.glb': glb(gltfJson('Desk', `,"images":[{"uri":"${WINDOWS_HOME_IN_JSON}"}]`)) });
    const res = run(win);
    expect(res.status).toBe(1);
    expect(res.out).toContain('[home path]');
    expect(res.out).not.toContain('bob');

    // JSON.parse keeps the last of two equal keys, but the first one's bytes still ship in the file.
    const dup = await fixture({ 'assets/desk.glb': glb(`{"asset":{"version":"2.0"},"nodes":[{"name":"${escaped}","name":"Desk"}]}`) });
    expect(run(dup).status).toBe(1);
  });

  it('reports a .glb it cannot read as a finding, not a skip', async () => {
    const notGltf = await fixture({ 'assets/desk.glb': Buffer.from([0, 1, 2, 3, 0, 0, 0, 0]) });
    const a = run(notGltf);
    expect(a.status).toBe(1);
    expect(a.out).toContain('[unreadable glb]');

    const brokenJson = await fixture({ 'assets/desk.glb': glb(`{"nodes":[{"name":"${TERM}"`) });
    const b = run(brokenJson);
    expect(b.status).toBe(1);
    expect(b.out).toContain('[unreadable glb]');
    expect(b.out).not.toContain(TERM);
  });

  it('reads the JSON chunk of a .glb whose vertex data is over the size cap', async () => {
    const big = glb(gltfJson(`${TERM} desk`), Buffer.alloc(8 * 1024 * 1024 + 16));
    const dir = await fixture({ 'assets/desk.glb': big });
    const { status, out } = run(dir);
    expect(status).toBe(1);
    expect(out).toContain('[denylist]');
    expect(out).not.toMatch(/desk\.glb\s+\(over/);
  });
});

describe('the git passes', () => {
  it('catches an identity that matches the denylist without printing it', async () => {
    const dir = await fixture({ 'README.md': 'clean prose\n' });
    scratchRepo(dir, { name: `${TERM} Maintainer`, email: NOREPLY_EMAIL });
    commitAll(dir, 'first commit');

    const { status, out } = run(dir);
    expect(status).toBe(1);
    expect(out).toContain('[git identity]');
    expect(out).toContain('git config user.name');
    expect(out).toContain('git log (author/committer name)');
    expect(out).not.toContain(TERM);
    expect(out).not.toContain(NOREPLY_EMAIL);
    expect(out).toMatch(/fresh\n?\s*history|git checkout --orphan/);
    // Strict by default; the hint names the per-clone switch for a maintainer who publishes under their name.
    expect(out).toContain('muxcode.publicCommitNames');
  });

  it('accepts a denylisted name on commits and in user.name once the clone sets muxcode.publicCommitNames', async () => {
    const dir = await fixture({ 'README.md': 'clean prose\n' });
    scratchRepo(dir, { name: `${TERM} Maintainer`, email: NOREPLY_EMAIL });
    commitAll(dir, 'first commit');
    git(dir, ['config', 'muxcode.publicCommitNames', 'true']);

    const { status, out } = run(dir);
    expect(status).toBe(0);
    expect(out).toContain('clean');
    expect(out).not.toContain(TERM);
  });

  it('muxcode.publicCommitNames covers names only: the term in an email, a file or a commit message is still caught', async () => {
    const cases: Array<{ what: string; where: string; build: (dir: string) => void; files?: Record<string, string> }> = [
      {
        what: 'an email',
        where: 'git log (author/committer email)',
        build: (dir) => {
          scratchRepo(dir, { name: `${TERM} Maintainer`, email: [TERM, 'users.noreply.github.com'].join('@') });
          commitAll(dir, 'first commit');
          git(dir, ['config', 'user.email', NOREPLY_EMAIL]);
        },
      },
      {
        what: 'a file',
        where: 'README.md',
        files: { 'README.md': `written by ${TERM}\n` },
        build: (dir) => {
          scratchRepo(dir, { name: `${TERM} Maintainer`, email: NOREPLY_EMAIL });
          commitAll(dir, 'first commit');
        },
      },
      {
        what: 'a commit message',
        where: 'commit message',
        build: (dir) => {
          scratchRepo(dir, { name: `${TERM} Maintainer`, email: NOREPLY_EMAIL });
          commitAll(dir, `thanks to ${TERM}`);
        },
      },
    ];
    for (const c of cases) {
      const dir = await fixture(c.files ?? { 'README.md': 'clean prose\n' });
      c.build(dir);
      git(dir, ['config', 'muxcode.publicCommitNames', 'true']);
      const { status, out } = run(dir);
      expect(status, c.what).toBe(1);
      expect(out, c.what).toContain(c.where);
      expect(out, c.what).toContain('denylist line 1');
      expect(out, c.what).not.toContain('git log (author/committer name)');
      expect(out, c.what).not.toContain(TERM);
    }
  });

  it("accepts a GitHub noreply address on somebody else's commits, so a fork or a fresh clone passes", async () => {
    const dir = await fixture({ 'README.md': 'clean prose\n' });
    scratchRepo(dir, { name: 'Maintainer', email: NOREPLY_EMAIL });
    commitAll(dir, 'the maintainer commits');
    // A contributor's clone: their own address is configured, the maintainer's is still in `git log`.
    git(dir, ['config', 'user.name', 'Contributor']);
    git(dir, ['config', 'user.email', 'contributor@example.com']);

    const { status, out } = run(dir);
    expect(status).toBe(0);
    expect(out).toContain('clean');
    expect(out).not.toContain(NOREPLY_EMAIL);
  });

  it("accepts GitHub's own web-flow committer, which every pull request merged in the web UI carries", async () => {
    const dir = await fixture({ 'README.md': 'clean prose\n' });
    scratchRepo(dir, { name: 'Maintainer', email: NOREPLY_EMAIL });
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'merged in the web UI'], { GIT_COMMITTER_NAME: 'GitHub', GIT_COMMITTER_EMAIL: WEB_FLOW_EMAIL });

    const { status, out } = run(dir);
    expect(status).toBe(0);
    expect(out).toContain('clean');
  });

  it('still rejects a real, non-noreply address in a commit', async () => {
    const dir = await fixture({ 'README.md': 'clean prose\n' });
    scratchRepo(dir, { name: 'Maintainer', email: PERSONAL_EMAIL });
    commitAll(dir, 'a commit under a real address');
    git(dir, ['config', 'user.email', 'contributor@example.com']);

    const { status, out } = run(dir);
    expect(status).toBe(1);
    expect(out).toContain('git log (author/committer email)');
    expect(out).not.toContain('someone.real');
  });

  it('catches a term that was committed and then deleted, and --worktree-only skips that pass', async () => {
    const dir = await fixture({ 'README.md': 'clean prose\n', 'docs/old.md': `the ${TERM} rename\n` });
    scratchRepo(dir);
    commitAll(dir, 'first commit');
    git(dir, ['rm', '-q', 'docs/old.md']);
    commitAll(dir, 'drop the old notes');

    const full = run(dir);
    expect(full.status).toBe(1);
    expect(full.out).toContain('history docs/old.md');
    expect(full.out).toContain('[denylist]');
    expect(full.out).not.toContain(TERM);

    const fast = run(dir, ['--worktree-only']);
    expect(fast.status).toBe(0);
    expect(fast.out).toContain('--worktree-only');
  });

  it('reads the JSON chunk of a .glb that was committed and then deleted', async () => {
    const dir = await fixture({ 'README.md': 'clean prose\n', 'assets/desk.glb': glb(gltfJson(`${TERM} desk`)) });
    scratchRepo(dir);
    commitAll(dir, 'first commit');
    git(dir, ['rm', '-q', 'assets/desk.glb']);
    commitAll(dir, 'drop the model');

    const { status, out } = run(dir);
    expect(status).toBe(1);
    expect(out).toContain('history assets/desk.glb');
    expect(out).toContain('[denylist]');
    expect(out).not.toContain(TERM);
  });

  it('catches a deleted file name and a commit message, and skips gitignored files', async () => {
    const dir = await fixture({
      'README.md': 'clean prose\n',
      '.gitignore': '.personal-denylist\nlocal.txt\n',
      'local.txt': `${TERM} stays out of the repo\n`,
    });
    scratchRepo(dir);
    commitAll(dir, 'first commit');
    await writeFile(path.join(dir, `${TERM}.md`), 'a file named after the project\n');
    commitAll(dir, `rename away from ${TERM}`);
    git(dir, ['rm', '-q', `${TERM}.md`]);
    commitAll(dir, 'drop it again');

    const { status, out } = run(dir);
    expect(status).toBe(1);
    expect(out).toContain('(gitignored)'); // local.txt is skipped, and reported as skipped
    expect(out).toContain('commit message');
    expect(out).not.toContain(TERM);
  });
});
