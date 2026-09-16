// JSON-file keychain probe (isolated instances / E2E, ARCHITECTURE §5.10): attribute-shaped entries only, re-read on every call.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createJsonFileKeychain, credentialsServiceName } from '../../../../src/main/claude/keychain';
import { makeTempDir } from '../../../fixtures/home.mjs';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('createJsonFileKeychain', () => {
  it('answers from the file, ignores malformed entries and non-Claude services, and re-reads it', async () => {
    const dir = makeTempDir('muxcode-keychain-file-');
    dirs.push(dir);
    const file = path.join(dir, 'keychain.json');
    const work = credentialsServiceName('/Users/alex/.claude-work');
    const k = createJsonFileKeychain(file);
    expect(await k.itemExists(work, 'alex')).toBe(false);          // missing file
    expect(await k.listServices()).toEqual([]);

    fs.writeFileSync(file, JSON.stringify({ items: [{ service: work, account: 'alex' }, { service: 'Other app', account: 'alex' }, { service: 1 }, null] }));
    expect(await k.itemExists(work, 'alex')).toBe(true);
    expect(await k.itemExists(work, 'someone-else')).toBe(false);
    expect(await k.listServices()).toEqual([{ service: work, account: 'alex' }]);

    fs.writeFileSync(file, '{ not json');
    expect(await k.itemExists(work, 'alex')).toBe(false);
  });
});
