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
//
// A blob that is there but will not decrypt is NOT the same as one that was never written, and callers are told which (`readSecret`).
// Treating the two alike was the quiet way to lose the Mac's identity: the next write replaced the unreadable blob with a new one,
// and every paired phone then failed its handshake for good with nothing on this Mac to say why. So an unreadable blob is set aside
// (`setAsideUnreadable`) before anything new is written over it, and never deleted — a login keychain that comes back, or a restored
// Migration Assistant copy, can still make it readable by renaming it back.
//
// **But only once its replacement exists.** A blob can fail to decrypt because the keychain is locked, or because the owner denied the
// Safe Storage prompt, and in that state the replacement cannot be encrypted either (`safeStorage` refuses both for the same reason).
// Setting the blob aside first would then leave a Mac with no file at all: the next launch, with the keychain back, would find nothing
// to read, mint a new key and an empty registry, and say nothing — while the blob that would have decrypted sat under a name nobody
// reads. So the order is always: encrypt the replacement (`sealSecret`), and only then move the old blob (§4.4). If the encryption
// throws, the old file stays exactly where it is and the caller fails, to be tried again at the next launch or the next switch-on.

import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The two `ElectronBindings` methods this module needs. Injected, so the service graph still builds in plain node. */
export interface SecretCrypto {
  encryptSecret(plain: string): string;
  decryptSecret(cipher: string): string;
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/**
 * `encryptSecret` could not encrypt: `safeStorage` is unavailable, which is a locked login keychain, a denied Safe Storage prompt or a
 * Mac that has not finished setting itself up. Nothing is wrong with what is on disk, and nothing on disk has been touched; it is
 * the owner's to retry later. Its message is what Settings shows, so it says what happened and what it did not cost.
 */
export class SecretsUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Remote control could not unlock its key on this Mac. Paired phones keep their pairing; try again once the Mac is unlocked.', options);
    // The class of failure the log names (`errorClass`), never the message.
    this.name = 'SecretsUnavailable';
  }
}

/**
 * Encrypts `plain`, or throws `SecretsUnavailableError`. This is the step a caller runs BEFORE it moves an unreadable blob out of
 * the way: if it throws, nothing has changed yet.
 */
export function sealSecret(plain: string, crypto: SecretCrypto): string {
  try {
    return crypto.encryptSecret(plain);
  } catch (e) {
    throw new SecretsUnavailableError({ cause: e });
  }
}

/** Creates `<userData>/remote` with 0700, and tightens it if it already existed with looser bits. */
export async function ensureSecretDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  // `mkdir` only applies `mode` when it creates the directory, so an existing one is tightened explicitly.
  await chmod(dir, DIR_MODE).catch(() => undefined);
}

/**
 * What is on disk under a secret file's name. `unreadable` is a blob that exists and cannot be used — empty, not decryptable, or
 * (decided by the caller, who knows the shape) not what it should hold — and is the one the caller must set aside rather than
 * overwrite.
 */
export type SecretRead =
  | { state: 'missing' }
  | { state: 'ok'; plain: string }
  | { state: 'unreadable' };

/**
 * Reads and decrypts a secret file, and says which way it failed. A keychain that moved machines is the ordinary cause of
 * `unreadable`; it must neither crash the app at startup nor read as "nothing stored" (see the header). A locked keychain reads as
 * `unreadable` too, because `decryptSecret` throws the same way for both — which is why `unreadable` alone is never a licence to move
 * the file: the caller proves it can encrypt a replacement first.
 */
export async function readSecret(file: string, crypto: SecretCrypto): Promise<SecretRead> {
  let cipher: string;
  try {
    cipher = await readFile(file, 'utf8');
  } catch (e) {
    // Only a file that is not there is `missing`; one that is there and cannot be read (permissions, a directory in its place) is not.
    return (e as { code?: unknown } | undefined)?.code === 'ENOENT' ? { state: 'missing' } : { state: 'unreadable' };
  }
  const trimmed = cipher.trim();
  if (trimmed === '') return { state: 'unreadable' };
  try {
    const plain = crypto.decryptSecret(trimmed);
    return plain === '' ? { state: 'unreadable' } : { state: 'ok', plain };
  } catch {
    return { state: 'unreadable' };
  }
}

/**
 * Reads and decrypts a secret file. Returns undefined when it is absent, empty, or cannot be decrypted. For a caller that is about to
 * write the file again, use `readSecret`: this one cannot tell it that what it is about to replace was a blob it could not read.
 */
export async function readSecretFile(file: string, crypto: SecretCrypto): Promise<string | undefined> {
  const read = await readSecret(file, crypto);
  return read.state === 'ok' ? read.plain : undefined;
}

/**
 * Renames an unreadable secret file to `<name>.unreadable-<epochMs>` in the same directory, so the write that follows does not
 * replace it. Returns the new path, or undefined when it could not be renamed (the file vanished, or the directory refuses): the
 * caller goes on either way, because remote control has to keep working and the blob is unreadable to this Mac as it stands.
 * Never throws, and never deletes. Call it only once the replacement is encrypted (`sealSecret`, or `writeSecretFile`'s `setAsideAt`,
 * which does both in the right order).
 */
export async function setAsideUnreadable(file: string, at: number): Promise<string | undefined> {
  const aside = `${file}.unreadable-${at}`;
  try {
    await rename(file, aside);
    return aside;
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

/**
 * Encrypts and writes a secret file, 0600, atomically, after whatever was already writing to it.
 *
 * `setAsideAt` is for a write that replaces a blob `readSecret` found unreadable: that blob is renamed to
 * `<name>.unreadable-<setAsideAt>` after the new content is encrypted and written to its temp name, and before the rename that puts
 * the new content in its place. A write that fails earlier — encryption refused, the disk full — leaves the old blob exactly where it
 * was (see the header). Rejects with `SecretsUnavailableError` when the encryption is what failed.
 */
export async function writeSecretFile(file: string, plain: string, crypto: SecretCrypto, setAsideAt?: number): Promise<void> {
  const after = writers.get(file) ?? Promise.resolve();
  // `.then(run, run)`: a failed write must not stop the next one, and there are only ever two of these files.
  const queued = after.then(() => writeNow(file, plain, crypto, setAsideAt), () => writeNow(file, plain, crypto, setAsideAt));
  writers.set(file, queued.then(() => undefined, () => undefined));
  await queued;
}

async function writeNow(file: string, plain: string, crypto: SecretCrypto, setAsideAt: number | undefined): Promise<void> {
  await ensureSecretDir(path.dirname(file));
  const cipher = sealSecret(plain, crypto);
  // Unique per write as well as per process, so a temp file can never be another writer's — including a second app instance's.
  const tmp = `${file}.${process.pid}.${(writeSeq = (writeSeq + 1) % 0xffff)}.tmp`;
  try {
    await writeFile(tmp, cipher, { encoding: 'utf8', mode: FILE_MODE });
    await chmod(tmp, FILE_MODE).catch(() => undefined);
    // The replacement is encrypted and on disk under its temp name: only now does the blob it replaces leave its own.
    if (setAsideAt !== undefined) await setAsideUnreadable(file, setAsideAt);
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}
