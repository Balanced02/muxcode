// Main's own reading of MuxCode's Electron fuses (src/main/computer/fuses.ts; ARCHITECTURE §5.21, TF 5.17): Settings' "Electron fuses"
// cell. The wire found in a chunked scan (a sentinel or a wire across a chunk boundary included), open / closed / unknown by the same
// rule as the helper's Fuses.swift (its test cases, verbatim), the two readings combined, and the real dev Electron read the same way
// @electron/fuses reads it: open, because the dev and E2E Electron is never flipped.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FUSE_INDEX, FUSE_SENTINEL, IMPERSONATION_FUSES, combineFuses, electronFramework, findFuseWire, ownFusesReader, readFuseWire, readOwnFuses,
  summarizeFuses,
} from '../../../../src/main/computer/fuses';

const require = createRequire(import.meta.url);
const desktop = path.resolve(__dirname, '../../../..');
const SENTINEL = Buffer.from(FUSE_SENTINEL, 'latin1');

/** Fuses.swift's test wire: 100 filler bytes, the sentinel, version, length, the states, two more bytes. */
const wire = (states: string, version = 1, before = 100): Buffer =>
  Buffer.concat([Buffer.alloc(before, 7), SENTINEL, Buffer.from([version, states.length]), Buffer.from(states, 'latin1'), Buffer.from([9, 9])]);
const summary = (bytes: Uint8Array) => summarizeFuses(findFuseWire(bytes));

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const tempFile = (bytes: Uint8Array): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mcc-ownfuses-'));
  temps.push(dir);
  const file = path.join(dir, 'Electron Framework');
  writeFileSync(file, bytes);
  return file;
};

describe('the fuse wire', () => {
  it('open, closed or unknown exactly as the helper decides (Fuses.swift testFuses)', () => {
    expect(summary(wire('11110100'))).toBe('open');      // Electron's defaults: RunAsNode, NodeOptions, NodeCliInspect on
    expect(summary(wire('01000000'))).toBe('closed');
    expect(summary(wire('0r0r'))).toBe('closed');        // removed counts as off
    expect(summary(wire('00010000'))).toBe('open');      // --inspect alone is enough to pose as MuxCode
    expect(summary(wire('0?0000'))).toBe('closed');      // index 1 (cookie encryption) is not one of the three
    expect(summary(wire('0000?0', 2))).toBe('unknown');
    expect(summary(wire('00'))).toBe('unknown');         // too short to hold fuse 3
    expect(summary(Buffer.alloc(64, 1))).toBe('unknown');
    expect(summary(wire('0000').subarray(0, -4))).toBe('unknown');   // cut off
    expect(summary(wire('0?00'))).toBe('closed');
    expect(summary(wire('00x0'))).toBe('unknown');       // an unreadable byte in one of the three
  });

  it('as MuxCode ships it (build/fuses.cjs) it is closed; as stock Electron 44.4.1 ships it, open', () => {
    expect(summary(wire('010011011'))).toBe('closed');
    expect(summary(wire('101100011'))).toBe('open');
    expect(IMPERSONATION_FUSES).toEqual([FUSE_INDEX.RunAsNode, FUSE_INDEX.EnableNodeOptionsEnvironmentVariable, FUSE_INDEX.EnableNodeCliInspectArguments]);
    expect(findFuseWire(wire('010011011'))).toEqual({ version: 1, states: '010011011' });
    expect(findFuseWire(Buffer.alloc(10))).toBeUndefined();
  });

  it('is the same wire the helper reads: the sentinel and the three fuses in Fuses.swift', () => {
    const swift = readFileSync(path.join(desktop, 'native/computer-helper/Sources/HelperCore/Fuses.swift'), 'utf8');
    expect(swift).toContain(`Array("${FUSE_SENTINEL}".utf8)`);
    expect(swift).toMatch(/let fuseIndexes = \[0, 2, 3\]/);
    expect((require('@electron/fuses/dist/constants') as { SENTINEL: string }).SENTINEL).toBe(FUSE_SENTINEL);
  });

  it('two readings combine to open when either is open, else closed when either is closed', () => {
    expect(combineFuses('closed', 'open')).toBe('open');
    expect(combineFuses('open', undefined)).toBe('open');
    expect(combineFuses('closed', undefined)).toBe('closed');
    expect(combineFuses(undefined, 'closed')).toBe('closed');
    expect(combineFuses('unknown', 'closed')).toBe('closed');
    expect(combineFuses('unknown', undefined)).toBe('unknown');
    expect(combineFuses(undefined, undefined)).toBe('unknown');
  });

  it('the framework of the running binary', () => {
    expect(electronFramework('/Applications/MuxCode.app/Contents/MacOS/MuxCode'))
      .toBe('/Applications/MuxCode.app/Contents/Frameworks/Electron Framework.framework/Electron Framework');
  });
});

describe('reading it from a binary, in chunks', () => {
  it('finds the wire wherever the chunks fall: before, across and after the sentinel, and across the wire itself', async () => {
    const bytes = wire('010011011', 1, 1000);
    const file = tempFile(bytes);
    for (const chunk of [290, 500, 1000, 1010, 1031, 1032, 1033, 1040, 4096]) {
      expect(await readFuseWire(file, chunk)).toEqual({ version: 1, states: '010011011' });
    }
  });

  it('no wire, a file shorter than the sentinel, and a wire cut off at the end of the file', async () => {
    expect(await readFuseWire(tempFile(Buffer.alloc(5000, 3)), 300)).toBeUndefined();
    expect(await readFuseWire(tempFile(Buffer.alloc(8, 3)), 300)).toBeUndefined();
    expect(await readFuseWire(tempFile(wire('0100').subarray(0, -4)), 300)).toBeUndefined();
  });

  it('readOwnFuses from an executable path: closed, open, and unknown when there is no framework to read', async () => {
    const app = mkdtempSync(path.join(os.tmpdir(), 'mcc-ownfuses-app-'));
    temps.push(app);
    const frameworkDir = path.join(app, 'Stand In.app', 'Contents', 'Frameworks', 'Electron Framework.framework');
    mkdirSync(frameworkDir, { recursive: true });
    const exe = path.join(app, 'Stand In.app', 'Contents', 'MacOS', 'Stand In');
    writeFileSync(path.join(frameworkDir, 'Electron Framework'), wire('010011011'));
    expect(await readOwnFuses(exe)).toBe('closed');
    writeFileSync(path.join(frameworkDir, 'Electron Framework'), wire('101100011'));
    expect(await readOwnFuses(exe)).toBe('open');
    expect(await readOwnFuses(path.join(app, 'Nothing.app', 'Contents', 'MacOS', 'Nothing'))).toBe('unknown');
  });

  it("a packaged build reads its fuses at launch, from the framework it started from; dev on first use; either way once", async () => {
    const app = mkdtempSync(path.join(os.tmpdir(), 'mcc-ownfuses-launch-'));
    temps.push(app);
    const frameworkDir = path.join(app, 'MuxCode.app', 'Contents', 'Frameworks', 'Electron Framework.framework');
    mkdirSync(frameworkDir, { recursive: true });
    const exe = path.join(app, 'MuxCode.app', 'Contents', 'MacOS', 'MuxCode');
    const framework = path.join(frameworkDir, 'Electron Framework');
    writeFileSync(framework, wire('101100011'));   // the build this process was started from: fuses open
    const reads: string[] = [];
    const inFlight: Promise<unknown>[] = [];
    const counted = (p: string) => {
      reads.push(p);
      const r = readOwnFuses(p);
      inFlight.push(r);
      return r;
    };
    const packaged = ownFusesReader(exe, true, counted);
    const dev = ownFusesReader(exe, false, counted);
    expect(reads).toEqual([exe]);   // the packaged one started at once, the dev one not yet
    await inFlight[0];
    // An update copies a closed build over the bundle while this MuxCode runs; Settings is opened afterwards.
    writeFileSync(framework, wire('010011011'));
    expect(await packaged()).toBe('open');
    expect(await packaged()).toBe('open');
    expect(await dev()).toBe('closed');
    expect(await dev()).toBe('closed');
    expect(reads).toEqual([exe, exe]);
  });

  it('the real dev Electron reads as @electron/fuses reads it, and is open (the dev and E2E Electron is never flipped)', async () => {
    const dev = path.join(path.dirname(require.resolve('electron/package.json')), 'dist', 'Electron.app');
    const exe = path.join(dev, 'Contents', 'MacOS', 'Electron');
    const ours = await readFuseWire(electronFramework(exe));
    const theirs = await (require('@electron/fuses') as { getCurrentFuseWire: (p: string) => Promise<Record<string, unknown>> }).getCurrentFuseWire(dev);
    const length = Object.keys(theirs).filter((k) => k !== 'version').length;
    expect(ours).toEqual({ version: Number(theirs.version), states: String.fromCharCode(...Array.from({ length }, (_, i) => theirs[i] as number)) });
    expect(await readOwnFuses(exe)).toBe('open');
  });
});
