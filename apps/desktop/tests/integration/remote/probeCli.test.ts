// The probe as the owner will actually run it (docs/REMOTE.md §7): `node --import ./tools/ts-aliases.mjs tools/remote-probe.ts
// connect …`, in its own process, against a real listener.
//
// The other files in this directory import `RemoteProbe` and drive it as a library, which leaves the parts that only exist in the
// command line untested: the argument parsing, the state file holding the phone's own key and the Mac's pinned one, the cold sync,
// the transcript it prints and the totals it ends with. Those are what the owner sees in Phase 3, so they get a test.
//
// The scratch directory is made per test and removed afterwards; nothing is written anywhere else.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { toBase64Url } from '@protocol/noise/bytes';
import { writeProbeState } from '../../../tools/remote-probe';
import { makeTempDir } from '../../fixtures/home.mjs';
import { startHarness, seedProject, waitFor, measured, type RemoteHarness } from './harness';

const run = promisify(execFile);
const desktop = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..');

let h: RemoteHarness;
let scratch: string;

beforeEach(async () => {
  h = await startHarness();
  scratch = makeTempDir('muxcode-probe-cli-');
});

afterEach(async () => {
  await h?.cleanup();
  fs.rmSync(scratch, { recursive: true, force: true });
});

describe('the probe on the command line', () => {
  it('reconnects from its state file, cold-syncs, prints the transcript and reports its totals', async () => {
    await h.startRemote({ clock: 'real' });
    const { conversationId } = await seedProject(h);
    await h.api.conversations.send(conversationId, 'Plan the layout pass');
    await waitFor(
      () => h.events.some((e) => e.type === 'session.items' && e.conversationId === conversationId && e.items.some((i) => i.kind === 'turn_result')),
      'a turn to put something in the transcript',
      30_000,
    );

    // Pair as a library, which is what the `pair` subcommand does, then hand the CLI the state it would have written itself.
    const paired = await h.pair({ device: { name: 'Alex phone', platform: 'ios', app: '1.0.0 (1)' } });
    paired.probe.close();
    const stateFile = path.join(scratch, 'probe.json');
    writeProbeState(stateFile, {
      version: 1,
      sk: toBase64Url(paired.staticKeyPair.secretKey),
      macStatic: toBase64Url(paired.macStatic),
      host: '127.0.0.1',
      port: h.port,
      deviceId: 'probe-cli',
    });
    expect(fs.statSync(stateFile).mode & 0o777).toBe(0o600);

    const started = Date.now();
    const { stdout } = await run(
      process.execPath,
      ['--import', './tools/ts-aliases.mjs', 'tools/remote-probe.ts', 'connect', `127.0.0.1:${h.port}`,
        '--session', conversationId, '--state', stateFile, '--no-follow'],
      { cwd: desktop, timeout: 60_000 },
    );
    const cliMs = Date.now() - started;

    // What the owner reads: the welcome, the session list, the transcript and the totals.
    expect(stdout).toContain('welcome from MuxCode 0.1.0-test');
    expect(stdout).toContain('capabilities none (read and prompt)');
    expect(stdout).toContain(conversationId);
    expect(stdout).toContain('> Plan the layout pass');
    expect(stdout).toMatch(/Echo: Plan the layout pass/);
    expect(stdout).toContain('—— totals ');
    expect(stdout).toMatch(/closed\s+4400/);
    // Nothing secret is ever printed: not the pinned keys, not the state file's contents.
    expect(stdout).not.toContain(toBase64Url(paired.staticKeyPair.secretKey));

    measured(`probe CLI: ${cliMs} ms for node start, IK, cold sync and one transcript`);
    expect(h.remote.state().devices[0]!.connected).toBe(false);          // it closed the socket on its way out

    // `--send` is the other half of the tool: a prompt from the "phone", carrying a `msgId` so a retry after a flaky socket cannot
    // send it twice (§2.3). With `--no-follow` it sends and leaves, and the Mac runs the turn regardless.
    const sent = await run(
      process.execPath,
      ['--import', './tools/ts-aliases.mjs', 'tools/remote-probe.ts', 'connect', `127.0.0.1:${h.port}`,
        '--session', conversationId, '--state', stateFile, '--send', 'Hello from my phone', '--no-follow', '--quiet'],
      { cwd: desktop, timeout: 60_000 },
    );
    expect(sent.stdout).toContain('—— totals ');
    await waitFor(
      () => h.events.some((e) => e.type === 'session.items' && e.conversationId === conversationId
        && e.items.some((i) => i.kind === 'assistant_text' && i.text === 'Echo: Hello from my phone')),
      "the turn the probe's prompt started",
      30_000,
    );
  }, 120_000);
});
