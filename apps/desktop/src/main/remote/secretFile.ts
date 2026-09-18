// The one way remote control puts a secret on disk (docs/REMOTE.md §4.4).
//
// Everything under `<userData>/remote/` — the Mac's static private key and the device registry — goes through
// `ElectronBindings.encryptSecret` (Electron `safeStorage`, login-keychain-backed) before it is written, and comes back through
// `decryptSecret`. Nothing else in the repo may call those two.
//
// Deliberately NOT the `security` CLI and not a keychain read of any kind: CLAUDE.md keeps keychain access attribute-only, and what
// macOS protects here is only *our own* blob, never Claude's items. The consequence is stated in the UI rather than hidden: losing
// the blob — a new Mac, a keychain reset, a Migration Assistant move — forces every device to re-pair with physical access.
//
// The file is 0600 inside a 0700 directory, written to a temp name and renamed, so a crash mid-write leaves the previous blob intact
// rather than half a JSON document that decrypts to nothing.

import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The two `ElectronBindings` methods this module needs. Injected, so the service graph still builds in plain node. */
export interface SecretCrypto {
  encryptSecret(plain: string): string;
  decryptSecret(cipher: string): string;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** Creates `<userData>/remote` with 0700, and tightens it if it already existed with looser bits. */
export async function ensureSecretDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  // `mkdir` only applies `mode` when it creates the directory, so an existing one is tightened explicitly.
  await chmod(dir, DIR_MODE).catch(() => undefined);
}

/**
 * Reads and decrypts a secret file. Returns undefined when it is absent, empty, or cannot be decrypted — a keychain that moved
 * machines is the ordinary cause and it must read as "nothing stored" rather than crash the app at startup.
 */
export async function readSecretFile(file: string, crypto: SecretCrypto): Promise<string | undefined> {
  let cipher: string;
  try {
    cipher = await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
  const trimmed = cipher.trim();
  if (trimmed === '') return undefined;
  try {
    const plain = crypto.decryptSecret(trimmed);
    return plain === '' ? undefined : plain;
  } catch {
    return undefined;
  }
}

/**
 * One writer at a time per file, and the order they were asked for. Two overlapping writes would otherwise share a temp name and
 * race their renames — the loser fails with `ENOENT` and its change is lost — and that is not hypothetical: a device's `touch` on
 * connect runs while the owner revokes another device, and both write `devices.enc`. Queueing is cheaper than reasoning about which
 * of the two snapshots should win.
 */
const writers = new Map<string, Promise<void>>();
let writeSeq = 0;

/** Encrypts and writes a secret file, 0600, atomically, after whatever was already writing to it. */
export async function writeSecretFile(file: string, plain: string, crypto: SecretCrypto): Promise<void> {
  const after = writers.get(file) ?? Promise.resolve();
  // `.then(run, run)`: a failed write must not stop the next one, and there are only ever two of these files.
  const queued = after.then(() => writeNow(file, plain, crypto), () => writeNow(file, plain, crypto));
  writers.set(file, queued.then(() => undefined, () => undefined));
  await queued;
}

async function writeNow(file: string, plain: string, crypto: SecretCrypto): Promise<void> {
  await ensureSecretDir(path.dirname(file));
  const cipher = crypto.encryptSecret(plain);
  // Unique per write as well as per process, so a temp file can never be another writer's — including a second app instance's.
  const tmp = `${file}.${process.pid}.${(writeSeq = (writeSeq + 1) % 0xffff)}.tmp`;
  try {
    await writeFile(tmp, cipher, { encoding: 'utf8', mode: FILE_MODE });
    await chmod(tmp, FILE_MODE).catch(() => undefined);
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}
