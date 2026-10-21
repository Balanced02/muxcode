// Runs tests/fixtures/fake-grok.smoke.mjs (plain node) inside `npm test`: every exit 3 / 64 / 97 rule of fake-grok fires, and the ACP
// shapes the later phases build on hold (ARCHITECTURE §7b). Temp HOMEs only.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIXTURES_DIR } from '../../fixtures/home.mjs';

describe('fake-grok', () => {
  it('passes its smoke test', () => {
    const r = spawnSync(process.execPath, [path.join(FIXTURES_DIR, 'fake-grok.smoke.mjs')], { encoding: 'utf8', timeout: 110_000 });
    const failed = r.stdout.split('\n').filter((l) => l.startsWith('FAIL')).join('\n');
    expect(failed).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/\n(\d+)\/\1 passed\n/);
  }, 120_000);
});
