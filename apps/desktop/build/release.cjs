// Release builds: what a DMG anyone can download needs on top of a local build (docs/RELEASING.md, ARCHITECTURE §5.8b).
// build/sign.cjs (afterPack) and build/release-artifacts.cjs (afterAllArtifactBuild) call into this file only when
// MUXCODE_RELEASE=1, which `npm run dist:release` sets; a plain `npm run dist` never touches it.
//
// A release build differs from a local one in four ways:
//   1. Developer ID. Gatekeeper only opens a downloaded app signed with a "Developer ID Application" certificate. An Apple
//      Development identity (or ad hoc) is refused, unless MUXCODE_RELEASE_DRY_RUN=1, which also skips notarization: a dry run
//      exercises the whole release path on a Mac without the certificate, and its output is not for distribution.
//   2. The hardened runtime and a secure timestamp on every piece of code, which notarization requires. That includes the
//      Mach-O files electron-builder unpacks into Contents/Resources (node-pty's pty.node and spawn-helper), which `codesign
//      --deep` does not reach: it signs nested bundles, not loose binaries among the resources.
//   3. No Claude Code binary. The SDK's platform package (© Anthropic PBC, all rights reserved) is left out by
//      electron-builder.release.cjs, and assertNoClaudeBinary() fails the build if any of it got in anyway. MuxCode then runs
//      the owner's own install (src/main/claude/binary.ts falls back to it).
//   4. Notarized and stapled: the app before it goes into the DMG (so it opens offline), then the signed DMG itself.
//
// Nothing personal is printed: identities are used by hash or by kind, the notary's answers are reduced to a status and the
// issues it lists, and Gatekeeper's verdict to pass or fail (its output names the certificate's owner).

const { execFileSync, spawnSync } = require('node:child_process');
const { closeSync, existsSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, lstatSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** The SDK's platform package that carries the `claude` binary. Release builds must not contain it. */
const CLAUDE_BINARY_PACKAGE = '@anthropic-ai/claude-agent-sdk-darwin-arm64';
/** The hardened-runtime entitlements MuxCode and its Electron helpers are signed with in a release build. */
const ENTITLEMENTS = path.join(__dirname, 'entitlements.mac.plist');

const isRelease = (env = process.env) => env.MUXCODE_RELEASE === '1';
const isDryRun = (env = process.env) => env.MUXCODE_RELEASE_DRY_RUN === '1';

/** `codesign --timestamp` for a release (it needs the network: Apple's timestamp server), none for a local build. */
function timestampFlag(env = process.env) {
  return isRelease(env) ? '--timestamp' : '--timestamp=none';
}

/** The identity a release may be signed with. Pure; `identity` is identity.cjs pickIdentity()'s answer. Throws with the reason. */
function assertReleaseIdentity(identity, env = process.env) {
  if (identity.adHoc) {
    throw new Error('Release build: no signing identity. A release needs a "Developer ID Application" certificate (docs/RELEASING.md).');
  }
  const developerId = identity.kind === 'Developer ID Application' || identity.kind === 'MUXCODE_SIGN_IDENTITY';
  if (!developerId && !isDryRun(env)) {
    throw new Error(`Release build: signing with ${identity.kind}, which Gatekeeper refuses on other Macs. Use a "Developer ID ` +
      'Application" certificate, or set MUXCODE_RELEASE_DRY_RUN=1 for a build that is not for distribution (docs/RELEASING.md).');
  }
}

/** Whether `codesign -dvv` says the code is signed by a Developer ID Application certificate. Returns a boolean only, never the name. */
function signedWithDeveloperId(target) {
  const out = spawnSync('codesign', ['-dvv', target], { encoding: 'utf8' });
  return /^Authority=Developer ID Application:/m.test(`${out.stdout ?? ''}${out.stderr ?? ''}`);
}

// Mach-O magic numbers, as the first four bytes read big-endian: thin 32/64-bit in either byte order, and universal (fat).
const MACHO_MAGICS = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

/** Whether the first bytes of a file are a Mach-O header. Pure. (0xcafebabe is also a Java class file; there are none in the app.) */
function isMachOHeader(buf) {
  return buf.length >= 4 && MACHO_MAGICS.has(buf.readUInt32BE(0));
}

function readHead(file) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4);
    return buf.subarray(0, readSync(fd, buf, 0, 4, 0));
  } finally {
    closeSync(fd);
  }
}

/**
 * Every loose Mach-O file under `dir` (Contents/Resources): what `codesign --deep` leaves unsigned and notarization rejects.
 * Bundles are skipped (a .app or .framework is signed as a whole), and so are archives, which hold no loose code.
 */
function looseMachOFiles(dir) {
  const found = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (/\.(app|framework|bundle|xpc|appex)$/.test(entry.name)) continue;
        walk(p);
      } else if (entry.isFile() && !/\.(asar|zip|json|js|mjs|cjs|map|txt|md)$/.test(entry.name)) {
        if (lstatSync(p).size >= 4 && isMachOHeader(readHead(p))) found.push(p);
      }
    }
  };
  if (existsSync(dir)) walk(dir);
  return found.sort();
}

/**
 * Where the Claude Code binary would be if a release build carried it, as a list of problems (empty when it is absent). Pure over
 * its inputs: `unpackedExists` says whether the unpacked package folder exists, `asarHeaderJson` is app.asar's header as text.
 */
function claudeBinaryProblems({ unpackedExists, asarHeaderJson }) {
  const problems = [];
  if (unpackedExists) problems.push(`app.asar.unpacked holds ${CLAUDE_BINARY_PACKAGE}`);
  // The asar header is JSON keyed by path segment: the package's scope and name are nested keys.
  if (/"claude-agent-sdk-darwin-[a-z0-9]+"\s*:/.test(asarHeaderJson ?? '')) problems.push(`app.asar holds ${CLAUDE_BINARY_PACKAGE}`);
  return problems;
}

/** Fails the build if the packed app carries the Claude Code binary anywhere. */
function assertNoClaudeBinary(app, asarHeader) {
  const resources = path.join(app, 'Contents', 'Resources');
  const problems = claudeBinaryProblems({
    unpackedExists: existsSync(path.join(resources, 'app.asar.unpacked', 'node_modules', ...CLAUDE_BINARY_PACKAGE.split('/'))),
    asarHeaderJson: asarHeader(path.join(resources, 'app.asar')).toString('utf8'),
  });
  if (problems.length) {
    throw new Error(`Release build: the Claude Code binary is in the app (${problems.join('; ')}). It is Anthropic's and may not be ` +
      'redistributed: build with electron-builder.release.cjs (`npm run dist:release`).');
  }
}

/** notarytool's credentials from the environment, as arguments (never printed), or null when none are set. Pure. */
function notaryAuthArgs(env = process.env) {
  if (env.APPLE_API_KEY && env.APPLE_API_KEY_ID && env.APPLE_API_ISSUER) {
    return ['--key', env.APPLE_API_KEY, '--key-id', env.APPLE_API_KEY_ID, '--issuer', env.APPLE_API_ISSUER];
  }
  if (env.MUXCODE_NOTARY_PROFILE) return ['--keychain-profile', env.MUXCODE_NOTARY_PROFILE];
  return null;
}

/** The status and submission id in `notarytool submit --output-format json`'s answer. Pure; throws when it isn't that JSON. */
function parseNotaryAnswer(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw new Error('notarytool did not answer with JSON');
  }
  return { id: typeof parsed.id === 'string' ? parsed.id : undefined, status: typeof parsed.status === 'string' ? parsed.status : 'Unknown' };
}

/** The issues in a notary log, one line each (path: message). Pure; the rest of the log is not printed. */
function notaryIssues(logJson) {
  try {
    const log = JSON.parse(logJson);
    return (Array.isArray(log.issues) ? log.issues : []).map((i) => `${i.path ?? '?'}: ${i.message ?? i.severity ?? 'issue'}`);
  } catch {
    return [];
  }
}

/**
 * Submits `target` (an .app, zipped first, or a .dmg) to Apple's notary service, waits, and staples the ticket to it. Throws with the
 * notary's issues when it is not accepted. Takes a few minutes.
 */
function notarizeAndStaple(target, env = process.env) {
  const auth = notaryAuthArgs(env);
  if (!auth) {
    throw new Error('Release build: no notarization credentials. Set APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER, or ' +
      'MUXCODE_NOTARY_PROFILE (docs/RELEASING.md), or MUXCODE_RELEASE_DRY_RUN=1 for a build that is not for distribution.');
  }
  const temp = mkdtempSync(path.join(os.tmpdir(), 'muxcode-notarize-'));
  try {
    let submission = target;
    if (target.endsWith('.app')) {
      submission = path.join(temp, `${path.basename(target, '.app')}.zip`);
      execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', target, submission], { stdio: 'inherit' });
    }
    console.log(`  • notarizing        ${path.basename(target)} (this waits for Apple, usually a few minutes)`);
    const submit = spawnSync('xcrun', ['notarytool', 'submit', submission, ...auth, '--wait', '--timeout', '60m', '--output-format', 'json'],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const answer = parseNotaryAnswer(submit.stdout ?? '');
    if (answer.status !== 'Accepted') {
      const log = answer.id
        ? spawnSync('xcrun', ['notarytool', 'log', answer.id, ...auth], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).stdout ?? ''
        : '';
      const issues = notaryIssues(log);
      throw new Error(`Notarization of ${path.basename(target)}: ${answer.status}${answer.id ? ` (submission ${answer.id})` : ''}` +
        (issues.length ? `\n    ${issues.join('\n    ')}` : ''));
    }
    execFileSync('xcrun', ['stapler', 'staple', target], { stdio: 'inherit' });
    execFileSync('xcrun', ['stapler', 'validate', target], { stdio: 'inherit' });
    console.log(`  • notarized         ${path.basename(target)}: accepted and stapled`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Gatekeeper's verdict as a boolean. Its output names the certificate's owner, so it is not printed. */
function gatekeeperAccepts(target) {
  const args = target.endsWith('.dmg')
    ? ['--assess', '--type', 'open', '--context', 'context:primary-signature', target]
    : ['--assess', '--type', 'execute', target];
  return spawnSync('spctl', args, { encoding: 'utf8' }).status === 0;
}

module.exports = {
  CLAUDE_BINARY_PACKAGE,
  ENTITLEMENTS,
  isRelease,
  isDryRun,
  timestampFlag,
  assertReleaseIdentity,
  signedWithDeveloperId,
  isMachOHeader,
  looseMachOFiles,
  claudeBinaryProblems,
  assertNoClaudeBinary,
  notaryAuthArgs,
  parseNotaryAnswer,
  notaryIssues,
  notarizeAndStaple,
  gatekeeperAccepts,
};
