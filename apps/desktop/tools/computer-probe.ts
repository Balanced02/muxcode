// The Phase A check of the computer helper on a real Mac, with no permission grant (docs/ARCHITECTURE.md §5.21, TF 5.17, the owner's
// checklist A1). Build the dev helper first (`npm run helper:dev`), then:
//
//   npm run helper:probe                 # ELECTRON_RUN_AS_NODE=1 electron --import ./tools/ts-aliases.mjs tools/computer-probe.ts
//   npm run helper:probe -- --negative   # also: a stranger is refused, and a helper started the wrong way is not used
//
// It runs as the dev Electron binary — the one peer the dev helper accepts (by cdhash) — and drives main's own HelperClient: launch
// with `open -g -j`, connect, muxcode-peercheck on fd 3, hello, status. It prints what it saw as JSON: responsibleSelf (true = the
// helper is its own responsible process), the helper's signature as peercheck read it (identifier, same team, hardened runtime),
// its parent (launchd = 1), any CLAUDE*/ANTHROPIC_* name that reached its env (none), the fuses of MuxCode's Electron, and the
// permission state (preflight only: nothing prompts).
// With --negative: /usr/bin/nc connecting to the socket is closed unanswered and counted in peerRefusals; and the helper binary
// started directly (not through LaunchServices) reports responsibleSelf false, which main refuses to use.

import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { version as appVersion } from '../package.json';
import { helperChildEnv } from '../src/main/computer/helperEnv';
import { HelperClient, type HelperTarget } from '../src/main/computer/HelperClient';
import { selectHelper } from '../src/main/computer/helperPaths';
import { runPeercheck } from '../src/main/computer/peercheck';
import net from 'node:net';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const negative = process.argv.includes('--negative');
const shown = (p: string | null | undefined) => (p ? path.relative(desktop, p) || '.' : p);
const base = { ...process.env };
delete base.ELECTRON_RUN_AS_NODE;   // ours, to run as node: `open` would hand it to the helper (TF 5.17)
const childEnv = () => helperChildEnv(base);

const selection = selectHelper({ isPackaged: false, execPath: process.execPath, devRoot: desktop, env: {} });
if (selection.kind !== 'app') {
  console.error(selection.kind === 'missing' ? selection.reason : 'not the dev helper');
  process.exit(2);
}
const target: HelperTarget = selection;
const report: Record<string, unknown> = { helper: shown(target.appPath), socket: target.socketPath };

const client = new HelperClient({ target, appVersion, childEnv, log: (line) => console.error(line) });
const state = await client.start();
report.phase = state.phase;
if (state.phase !== 'ready' || !state.hello) {
  report.error = state.error;
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}
const hello = state.hello;
report.hello = { build: hello.build, helperVersion: hello.helperVersion, responsibleSelf: hello.responsibleSelf, features: hello.features };
report.parentPid = Number(execFileSync('/bin/ps', ['-o', 'ppid=', '-p', String(hello.pid)], { encoding: 'utf8' }).trim());
// `open` hands the helper its own env (TF 5.17): names only, of anything the §0 rule 3 recipe drops, that reached the helper.
const helperEnv = execFileSync('/bin/ps', ['eww', '-o', 'command=', '-p', String(hello.pid)], { encoding: 'utf8' });
report.helperEnvLeaks = [...new Set([...helperEnv.matchAll(/(?:^|\s)((?:CLAUDE|ANTHROPIC_)[A-Z0-9_]*|AI_AGENT|NODE_OPTIONS|DEBUG|ELECTRON_RUN_AS_NODE)=/g)].map((m) => m[1]))];

// peercheck once more, to print what it reads (HelperClient only keeps the verdict).
const second = await new Promise<net.Socket>((resolve, reject) => {
  const s = net.createConnection(target.socketPath, () => resolve(s));
  s.once('error', reject);
});
const peer = await runPeercheck({ peercheckPath: target.peercheckPath, socket: second, expectIdentifier: target.bundleId, env: childEnv() });
second.destroy();   // the helper answers a second controller `busy`; nothing was sent
report.peercheck = { ok: peer.ok, identifier: peer.identifier, sameTeam: peer.sameTeam, runtime: peer.runtime, mainExecutable: shown(peer.mainExecutable) };

report.status = await client.request('status', {});

if (negative) {
  const before = (report.status as { peerRefusals: number }).peerRefusals;
  // A stranger: Apple's nc, a child of this process, as any Bash command in a session would be.
  execFileSync('/bin/sh', ['-c', `printf '\\000\\000\\000\\002{}' | /usr/bin/nc -U '${target.socketPath}' | wc -c`], { encoding: 'utf8' });
  await new Promise((r) => setTimeout(r, 300));
  const after = (await client.request('status', {})).peerRefusals;
  report.strangerRefused = after === before + 1;

  // The helper started directly by this process instead of by LaunchServices: macOS would charge its permissions to us.
  await client.stop();
  let direct: ReturnType<typeof spawn> | undefined;
  const directClient = new HelperClient({
    target, appVersion, childEnv,
    timing: { maxFailures: 1, connectBudgetMs: 3_000 },
    launch: async (_t, env) => {
      direct = spawn(target.executablePath, [], { env, stdio: 'ignore' });
      return {};
    },
  });
  const directState = await directClient.start();
  report.directSpawn = { phase: directState.phase, error: directState.error };
  await directClient.stop();
  direct?.kill();
} else {
  await client.stop();
}
console.log(JSON.stringify(report, null, 2));
process.exit(0);
