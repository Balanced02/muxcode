// Which code-signing identity a build uses (ARCHITECTURE §5.8b, §5.21). Shared by build/sign.cjs (the packaged app) and
// scripts/build-computer-helper.mjs (the dev computer helper, which signs itself).
//
// `MUXCODE_SIGN_IDENTITY` when set (any `codesign --sign` value; `-` forces ad-hoc), else this Mac's first valid "Developer ID
// Application" identity, else its first "Apple Development" one, else ad-hoc. Nothing personal is written into the repo or the log:
// the identity is looked up at build time and named by its hash, and the log says only which KIND it is.
//
// macOS keys privacy grants (TCC) to the code's designated requirement. A Developer ID requirement names the identifier and the
// team, and survives rebuilds and certificate renewals; switching to Apple Development changes it, and the helper's grants with it.

const { spawnSync } = require('node:child_process');

/** The code-signing identities this Mac has, from `security find-identity` (names and hashes only — never a key). */
function codesigningIdentities() {
  const out = spawnSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
  if (out.status !== 0) return [];
  return [...`${out.stdout ?? ''}`.matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"$/gm)].map((m) => ({ hash: m[1], name: m[2] }));
}

/** What to pass to `codesign --sign`, and how to describe it in the build log (the kind of identity, not whose it is). */
function pickIdentity() {
  const forced = process.env.MUXCODE_SIGN_IDENTITY?.trim();
  if (forced) return { sign: forced, kind: forced === '-' ? 'ad-hoc (MUXCODE_SIGN_IDENTITY)' : 'MUXCODE_SIGN_IDENTITY', adHoc: forced === '-' };
  const all = codesigningIdentities();
  for (const kind of ['Developer ID Application', 'Apple Development']) {
    const found = all.find((i) => i.name.startsWith(`${kind}:`));
    if (found) return { sign: found.hash, kind, adHoc: false };
  }
  return { sign: '-', kind: 'ad-hoc (no signing identity on this Mac: every build asks for folder access again)', adHoc: true };
}

/** `codesign -dvvv <path>` as key=value lines (it writes to STDERR). Values that name a person or a team are the caller's to not log. */
function describeCode(target) {
  const out = spawnSync('codesign', ['-dvvv', target], { encoding: 'utf8' });
  const text = `${out.stdout ?? ''}${out.stderr ?? ''}`;
  const field = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(text)?.[1];
  const flags = /^CodeDirectory v=\S+ size=\d+ flags=(0x[0-9a-f]+)/m.exec(text)?.[1];
  return {
    ok: out.status === 0,
    identifier: field('Identifier'),
    teamIdentifier: field('TeamIdentifier'),
    cdhash: field('CDHash'),
    flags: flags === undefined ? undefined : Number.parseInt(flags, 16),
  };
}

/**
 * The designated requirement to sign with so TCC grants survive rebuilds and certificate renewals: codesign's own default, with an
 * Apple Development certificate's `certificate leaf[subject.CN] = "Apple Development: <person> (<id>)"` replaced by the team, the
 * leaf's OU, as a Developer ID default already has it. Pure; `dr` is `codesign -d -r-`'s output after a first signing, `team` that
 * signature's TeamIdentifier. Undefined when the default already names the team, or there is no team (ad hoc): sign as is.
 */
function teamRequirement(dr, team) {
  const line = /designated => (.*)/.exec(dr)?.[1]?.trim();
  if (!line || !team || team === 'not set' || !/^[A-Z0-9]{10}$/.test(team)) return undefined;
  if (/certificate leaf\[subject\.OU\]\s*=/.test(line)) return undefined;
  const pinned = /certificate leaf\[subject\.CN\]\s*=\s*"[^"]*"/;
  if (!pinned.test(line)) return undefined;
  return `designated => ${line.replace(pinned, `certificate leaf[subject.OU] = "${team}"`)}`;
}

/** CS_RUNTIME: the hardened runtime bit in a CodeDirectory's flags. */
const CS_RUNTIME = 0x10000;

module.exports = { codesigningIdentities, pickIdentity, describeCode, teamRequirement, CS_RUNTIME };
