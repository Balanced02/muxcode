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
//
// Phase B (view only): it also calls the methods that need NO grant — displays, apps, resolveApp, icon, windows (titles off, and
// titles asked for without the grant), setOverlays and its overlayCheck event, watch/unwatch and its windows event, stop — and prints
// counts and shapes only: no app name, bundle id, window title or path, so the output is safe to paste into a public issue. It NEVER
// calls screenshot, requestPermission or keyWatch: those are the owner's steps at the Mac (plan §8.4), and the last two could raise
// a macOS prompt. (Run as node, it could not have them anyway: the dev helper's exec screen withholds every grant method from it.)
//
// Phase C (click), no grant: `activity` (the owner's idle times, from the HID state: a flagged peer's owner watch gets no tap), `watch
// {owner: true}` and its first `owner` event, and `hitTest` — the frontmost app's window at its own centre, a point on no display, and a
// Stop pill set with setOverlays. It never calls patch. With --negative, and ONLY while the dev helper does not hold Accessibility
// (status, a preflight), it sends click, drag, scroll, elementAt and focused, each aimed at a point on no display for an app that
// isn't there, and menuList and menuChoose (an app's own menus, the owner's decision of 2026-09-28) for an app that isn't there, and
// expects `no_accessibility` for every one: the helper refuses before it reads the request, so nothing is made, posted, pressed or
// prompted. If the dev helper does hold Accessibility, the probe sends none of them and says so.

import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { version as appVersion } from '../package.json';
import { helperChildEnv } from '../src/main/computer/helperEnv';
import { HelperClient, HelperRequestError, type HelperTarget } from '../src/main/computer/HelperClient';
import type { HelperEvent } from '../src/main/computer/wire';
import { selectHelper } from '../src/main/computer/helperPaths';
import { runPeercheck } from '../src/main/computer/peercheck';
import net from 'node:net';
import os from 'node:os';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const negative = process.argv.includes('--negative');
const shown = (p: string | null | undefined) => (p ? path.relative(desktop, p) || '.' : p);
const base = { ...process.env };
delete base.ELECTRON_RUN_AS_NODE;   // ours, to run as node: `open` would hand it to the helper (TF 5.17)
const childEnv = () => helperChildEnv(base);

const selection = selectHelper({ isPackaged: false, execPath: process.execPath, devRoot: desktop, home: os.homedir(), env: {} });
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
// peerScreen: the probe runs as node (ELECTRON_RUN_AS_NODE), so the dev helper names that and lends it none of its permissions — no
// screenshot, requestPermission, keyWatch or window titles for this peer, whatever the dev helper holds (CC-SEC-2).
report.hello = { build: hello.build, helperVersion: hello.helperVersion, responsibleSelf: hello.responsibleSelf, features: hello.features,
  peerScreen: hello.peerScreen ?? null };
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

// Phase B, the no-grant methods.
const events: HelperEvent[] = [];
client.on('event', (e: HelperEvent) => events.push(e));
const errorCode = (e: unknown) => (e instanceof HelperRequestError ? e.code : String(e));
const pngSize = (b64: string) => {
  const png = Buffer.from(b64, 'base64');
  const isPng = png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return { isPng, bytes: png.length, width: isPng ? png.readUInt32BE(16) : null, height: isPng ? png.readUInt32BE(20) : null };
};
const displays = await client.request('displays', {});
const mainDisplay = displays.find((d) => d.main);
report.displays = { count: displays.length, main: mainDisplay ? { frame: mainDisplay.frame, visibleFrame: mainDisplay.visibleFrame, scale: mainDisplay.scale } : null };
const apps = await client.request('apps', {});
report.apps = {
  count: apps.length,
  signed: apps.filter((a) => a.signed).length,
  platform: apps.filter((a) => a.platform).length,
  platformWithTeam: apps.filter((a) => a.platform && a.teamId !== null).length,   // 0: Apple's own apps carry no team
  active: apps.filter((a) => a.active).length,
  nested: apps.filter((a) => (a.enclosing ?? []).length > 0).length,   // Dock apps inside another app's bundle
};
const finder = await client.request('resolveApp', { bundleId: 'com.apple.finder' });
report.resolveFinder = { platform: finder.platform, signed: finder.signed, teamId: finder.teamId, installed: finder.installed, running: finder.running, pids: finder.pids.length };
report.resolveMissing = await client.request('resolveApp', { bundleId: 'com.example.not-installed' }).then(() => 'answered', errorCode);
// An app inside another app's bundle comes with the apps around it (security review CC-SEC-1): Passwords' menu bar extra lives inside
// Passwords.app, so main never-lists it with Passwords. Counts and a yes/no only.
report.resolveNested = await client.request('resolveApp', { bundleId: 'com.apple.Passwords.MenuBarExtra' })
  .then((r) => ({ enclosing: r.enclosing?.length ?? null, insidePasswords: r.enclosing?.[0]?.toLowerCase() === 'com.apple.passwords' }), errorCode);
report.icon = pngSize((await client.request('icon', { bundleId: 'com.apple.finder', px: 64 })).png);
// The frontmost app's windows; Finder's when no app is in front (a locked or idle Mac).
const front = apps.find((a) => a.active);
const windowsOf = front?.bundleId ?? 'com.apple.finder';
// The app as a grant names it: bundle id AND signer, which the helper checks against every window's owner.
const frontApp = front ?? apps.find((a) => a.bundleId === 'com.apple.finder');
const scope = [{ bundleId: windowsOf, teamId: frontApp?.platform ? null : frontApp?.teamId ?? null, platform: frontApp?.platform ?? true,
  ...(frontApp && !frontApp.platform && !frontApp.teamId && frontApp.cdhash ? { cdhash: frontApp.cdhash } : {}) }];
const plain = await client.request('windows', { apps: scope, titles: false });
const titled = await client.request('windows', { apps: scope, titles: true });
report.windows = {
  of: front ? 'the frontmost app' : 'Finder',
  count: plain.length,
  titles: plain.filter((w) => w.title !== undefined).length,                  // 0: none asked for
  titlesAskedWithoutGrant: titled.filter((w) => w.title !== undefined).length, // 0 while Screen Recording is denied
  onMainDisplay: plain.filter((w) => w.displayId === mainDisplay?.id).length,
};
await client.request('setOverlays', { windowIds: [], stopBar: null });
await client.request('watch', { apps: scope, maxHz: 4, owner: false });
await new Promise((r) => setTimeout(r, 700));
await client.request('unwatch', {});

// Phase C, no grant: what is at a point, and the owner's activity. Shapes and yes/no only. The window is the frontmost one of every
// running app the helper may list (a never-listed app, MuxCode included, lists none), hit-tested at its centre: the same window,
// unless something it may not list lies over that point.
const identity = (a: (typeof apps)[number]) => ({ bundleId: a.bundleId, teamId: a.platform ? null : a.teamId, platform: a.platform,
  ...(!a.platform && !a.teamId && a.cdhash ? { cdhash: a.cdhash } : {}) });
const everyWindow = await client.request('windows', { apps: apps.map(identity), titles: false });
const frontWindow = everyWindow[0];
if (frontWindow) {
  // Nine points inside it: where nothing it may not list lies over it, the hit is that very window.
  const grid = [0.25, 0.5, 0.75].flatMap((fx) => [0.25, 0.5, 0.75].map((fy) => ({
    x: Math.round(frontWindow.frame.x + frontWindow.frame.w * fx), y: Math.round(frontWindow.frame.y + frontWindow.frame.h * fy) })));
  const hits = await Promise.all(grid.map((pt) => client.request('hitTest', pt)));
  report.hitTestFrontWindow = {
    points: hits.length,
    thatWindow: hits.filter((hit) => hit.window?.id === frontWindow.id && hit.window.pid === frontWindow.pid).length,
    coveredByAnotherListedApp: hits.filter((hit) => hit.window && hit.window.id !== frontWindow.id && hit.never === null && !hit.muxcode).length,
    coveredByNeverListed: hits.filter((hit) => hit.never !== null && !hit.muxcode).length,
    coveredByMuxCode: hits.filter((hit) => hit.muxcode).length,
  };
}
report.hitTestOffDisplay = (await client.request('hitTest', { x: -30_000, y: -30_000 })).kind;
if (mainDisplay) {
  const pill = { x: mainDisplay.visibleFrame.x + mainDisplay.visibleFrame.w - 128, y: mainDisplay.visibleFrame.y + mainDisplay.visibleFrame.h - 48, w: 112, h: 32 };
  await client.request('setOverlays', { windowIds: [], stopBar: pill });
  report.hitTestStopPill = (await client.request('hitTest', { x: pill.x + 56, y: pill.y + 16 })).kind;
  await client.request('setOverlays', { windowIds: [], stopBar: null });
}
const activity = await client.request('activity', {});
report.activity = { source: activity.source, idleTimesAreNumbers: Number.isFinite(activity.mouseIdleMs) && Number.isFinite(activity.keyIdleMs),
  front: activity.front !== null };
await client.request('watch', { apps: scope, maxHz: 4, owner: true });
await new Promise((r) => setTimeout(r, 400));
await client.request('unwatch', {});
const owner = events.filter((e) => e.ev === 'owner');
report.ownerWatch = { events: owner.length, source: owner[0]?.d.source ?? null };   // 1 baseline (more only if the owner turned active/idle)

report.stop = await client.request('stop', {});
report.events = {
  overlayCheck: events.find((e) => e.ev === 'overlayCheck')?.d ?? null,
  windows: events.filter((e) => e.ev === 'windows').length,   // 1 per watch: the baseline, then only changes
  tcc: events.filter((e) => e.ev === 'tcc').length,
};

if (negative) {
  const before = (report.status as { peerRefusals: number }).peerRefusals;
  // A stranger: Apple's nc, a child of this process, as any Bash command in a session would be.
  execFileSync('/bin/sh', ['-c', `printf '\\000\\000\\000\\002{}' | /usr/bin/nc -U '${target.socketPath}' | wc -c`], { encoding: 'utf8' });
  await new Promise((r) => setTimeout(r, 300));
  const after = (await client.request('status', {})).peerRefusals;
  report.strangerRefused = after === before + 1;

  // Phase C: an untrusted helper refuses every Accessibility method before it reads the request — nothing is made, posted or asked
  // for. Sent only while the helper does not hold Accessibility (a preflight), and aimed at a point on no display, for an app that
  // isn't there, so even a helper that got it all wrong would have nowhere to click.
  const trust = await client.request('status', {});
  if (trust.accessibility === 'denied') {
    const nowhere = { x: -30_000, y: -30_000 };
    const nobody = { pid: 1, bundleId: 'com.example.nothing' };
    const answer = (p: Promise<unknown>) => p.then(() => 'answered', errorCode);
    report.untrustedInput = {
      click: await answer(client.request('click', { ...nowhere, expect: nobody })),
      drag: await answer(client.request('drag', { from: nowhere, to: nowhere, expect: nobody })),
      scroll: await answer(client.request('scroll', { ...nowhere, dy: 1, expect: nobody })),
      elementAt: await answer(client.request('elementAt', nowhere)),
      focused: await answer(client.request('focused', {})),
      menuList: await answer(client.request('menuList', { path: [], expect: nobody })),
      menuChoose: await answer(client.request('menuChoose', { path: ['File', 'Nothing'], expect: nobody })),
      postEvents: trust.postEvents ?? null,
    };
  } else {
    report.untrustedInput = 'skipped: the dev helper holds Accessibility';
  }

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
