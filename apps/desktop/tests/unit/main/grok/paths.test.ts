// Grok homes and session paths (ARCHITECTURE §5.3b, TF 10.4): the exact-string encoding, the 255-byte rule, locating a session by its
// id (the slug-plus-hash case included) and the stat-only checks. The folders are built by fake-grok's own rule (home.mjs).
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  GROK_MAX_CWD_DIR_BYTES, grokAuthFileExists, grokCwdDirName, grokHomeDir, grokSessionCwdElsewhere, grokSessionDir, grokSessionDirExists,
  grokSessionsDir, grokUpdatesPath, isGrokTranscriptPath, locateGrokSessionDir, locateGrokUpdatesPath,
} from '../../../../src/main/grok/paths';
import { grokCwdDirName as fakeGrokCwdDirName, makeTempDir } from '../../../fixtures/home.mjs';

const SID = '0190a000-0000-7000-8000-000000000000';
const SID2 = '0190a000-0000-7000-8000-000000000001';

describe('lexical paths', () => {
  it('configDir null is <home>/.grok; any other is the exact string', () => {
    expect(grokHomeDir(null, '/Users/alex')).toBe('/Users/alex/.grok');
    expect(grokHomeDir('/Users/alex/.grok-work', '/Users/alex')).toBe('/Users/alex/.grok-work');
    expect(grokSessionsDir('/Users/alex/.grok')).toBe('/Users/alex/.grok/sessions');
  });

  it('encodes the cwd exactly as given: no realpath, no normalising (TF 10.4)', () => {
    expect(grokCwdDirName('/tmp/x')).toBe('%2Ftmp%2Fx');
    expect(grokCwdDirName('/private/tmp/x')).toBe('%2Fprivate%2Ftmp%2Fx');
    expect(grokCwdDirName('/Users/alex/Harbor/')).toBe('%2FUsers%2Falex%2FHarbor%2F');
    expect(grokCwdDirName('/Users/alex/Lumen Studio')).toBe('%2FUsers%2Falex%2FLumen%20Studio');
    expect(grokCwdDirName('/Users/alex/café')).toBe('%2FUsers%2Falex%2Fcaf%C3%A9');
  });

  it('grokUpdatesPath is <home>/sessions/<encodeURIComponent(cwd)>/<id>/updates.jsonl and isGrokTranscriptPath accepts it', () => {
    const p = grokUpdatesPath('/Users/alex/.grok', '/Users/alex/Harbor', SID);
    expect(p).toBe(`/Users/alex/.grok/sessions/%2FUsers%2Falex%2FHarbor/${SID}/updates.jsonl`);
    expect(isGrokTranscriptPath(p)).toBe(true);
    expect(grokSessionDir('/Users/alex/.grok', '/Users/alex/Harbor', SID)).toBe(path.dirname(p!));
  });

  it('the 255-byte rule: an encoded name of 255 bytes is used as is, 256 is the unpredictable slug-plus-hash form', () => {
    // '/' encodes to 3 bytes: '/' + n letters is 3 + n bytes.
    const at = `/${'a'.repeat(GROK_MAX_CWD_DIR_BYTES - 3)}`;
    const over = `/${'a'.repeat(GROK_MAX_CWD_DIR_BYTES - 2)}`;
    expect(encodeURIComponent(at).length).toBe(255);
    expect(grokCwdDirName(at)).toBe(encodeURIComponent(at));
    expect(grokUpdatesPath('/h', at, SID)).toBe(`/h/sessions/${encodeURIComponent(at)}/${SID}/updates.jsonl`);
    expect(grokCwdDirName(over)).toBeUndefined();
    expect(grokUpdatesPath('/h', over, SID)).toBeUndefined();
    // Multi-byte characters count in encoded bytes: 85 × 'é' is 85 × 6 = 510 bytes.
    expect(grokCwdDirName(`/${'é'.repeat(85)}`)).toBeUndefined();
  });

  it('undefined for a non-UUID id, an empty cwd or one that cannot be encoded', () => {
    expect(grokUpdatesPath('/h', '/Users/alex/Harbor', 'not-a-uuid')).toBeUndefined();
    expect(grokUpdatesPath('/h', '/Users/alex/Harbor', `../${SID}`)).toBeUndefined();
    expect(grokCwdDirName('')).toBeUndefined();
    expect(grokCwdDirName('/x/\ud800')).toBeUndefined();
  });
});

describe('on disk (stat only)', () => {
  const tmp = makeTempDir('muxcode-grokpaths-');
  const home = path.join(tmp, '.grok');
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const makeSession = (cwd: string, sid: string, o: { summary?: boolean } = {}) => {
    const dir = path.join(home, 'sessions', fakeGrokCwdDirName(cwd), sid);
    mkdirSync(dir, { recursive: true });
    if (o.summary !== false) writeFileSync(path.join(dir, 'summary.json'), '{}\n');
    return dir;
  };

  it('locates a session by its cwd first, else by its id under any folder', async () => {
    const dir = makeSession('/Users/alex/Harbor', SID);
    expect(await locateGrokSessionDir(home, SID, '/Users/alex/Harbor')).toBe(dir);
    expect(await locateGrokSessionDir(home, SID)).toBe(dir);
    // A different spelling of the cwd still finds it by id (Grok keys the folder by the exact string, TF 10.4).
    expect(await locateGrokSessionDir(home, SID, '/private/Users/alex/Harbor')).toBe(dir);
    expect(await locateGrokUpdatesPath(home, SID)).toBe(path.join(dir, 'updates.jsonl'));
  });

  it('grokSessionCwdElsewhere names the other spelling a session is held under, and nothing it cannot compare (TF 10.4, 10.13)', async () => {
    const id = '0190a000-0000-7000-8000-00000000000c';
    makeSession('/tmp/harbor (2)', id);
    expect(await grokSessionCwdElsewhere(home, id, '/tmp/harbor (2)')).toBeUndefined();
    expect(await grokSessionCwdElsewhere(home, id, '/private/tmp/harbor (2)')).toBe('/tmp/harbor (2)');
    expect(await grokSessionCwdElsewhere(home, '0190a000-0000-7000-8000-0000000000fe', '/private/tmp/harbor (2)')).toBeUndefined();
    // A cwd past 255 bytes has no predictable folder (the slug-plus-hash form): grok resolves it, MuxCode compares nothing.
    expect(await grokSessionCwdElsewhere(home, id, `/${'x'.repeat(300)}`)).toBeUndefined();
    // A folder whose name is no encoded path (a slug) names no other spelling.
    const slugged = '0190a000-0000-7000-8000-00000000000d';
    mkdirSync(path.join(home, 'sessions', 'harbor-1a2b3c', slugged), { recursive: true });
    writeFileSync(path.join(home, 'sessions', 'harbor-1a2b3c', slugged, 'summary.json'), '{}\n');
    expect(await grokSessionCwdElsewhere(home, slugged, '/tmp/harbor')).toBeUndefined();
  });

  it('finds the slug-plus-hash folder of a cwd past 255 bytes', async () => {
    const long = `/Users/alex/${'berths-'.repeat(40)}`;
    expect(grokUpdatesPath(home, long, SID2)).toBeUndefined();
    const dir = makeSession(long, SID2);
    expect(path.basename(path.dirname(dir))).not.toBe(encodeURIComponent(long));
    expect(await locateGrokSessionDir(home, SID2, long)).toBe(dir);
    expect(await grokSessionDirExists(home, SID2)).toBe(true);
  });

  it('grokSessionDirExists needs the summary.json; an unknown, malformed or traversing id is false', async () => {
    const id = '0190a000-0000-7000-8000-00000000000a';
    makeSession('/Users/alex/Tempo', id, { summary: false });
    expect(await grokSessionDirExists(home, id)).toBe(false);
    expect(await grokSessionDirExists(home, '0190a000-0000-7000-8000-0000000000ff')).toBe(false);
    expect(await grokSessionDirExists(home, '..')).toBe(false);
    expect(await locateGrokSessionDir(home, `../${SID}`)).toBeUndefined();
    expect(await grokSessionDirExists(path.join(tmp, 'no-home'), SID)).toBe(false);
  });

  it('never follows a symlink to a session folder', async () => {
    const id = '0190a000-0000-7000-8000-00000000000b';
    const elsewhere = path.join(tmp, 'elsewhere', id);
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(path.join(elsewhere, 'summary.json'), '{}\n');
    mkdirSync(path.join(home, 'sessions', 'linked'), { recursive: true });
    symlinkSync(elsewhere, path.join(home, 'sessions', 'linked', id));
    expect(await locateGrokSessionDir(home, id)).toBeUndefined();
    expect(await grokSessionDirExists(home, id)).toBe(false);
  });

  it('grokAuthFileExists is a stat: a file only', async () => {
    const h = path.join(tmp, 'auth-home');
    mkdirSync(h, { recursive: true });
    expect(await grokAuthFileExists(h)).toBe(false);
    mkdirSync(path.join(h, 'auth.json'));
    expect(await grokAuthFileExists(h)).toBe(false);
    rmSync(path.join(h, 'auth.json'), { recursive: true });
    writeFileSync(path.join(h, 'auth.json'), '{}\n', { mode: 0o600 });
    expect(await grokAuthFileExists(h)).toBe(true);
  });
});
