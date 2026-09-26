#!/usr/bin/env node
// fake-computer-helper.mjs: a dependency-free stand-in for MuxCode Computer Helper, speaking the same wire (docs/ARCHITECTURE.md
// §5.21, src/main/computer/wire.ts), so unit, integration and E2E tests never need the Swift helper, a signature or a TCC grant.
// Main SPAWNS it (MUXCODE_COMPUTER_HELPER=fake:<path>, unpackaged builds only) and skips peercheck for it.
//
// Env
//   MUXCODE_COMPUTER_SOCKET   the socket to listen on (required; a stale socket file there is replaced, as the real helper does)
//   FAKE_HELPER_WORLD         a JSON file, re-read on EVERY request, so a test can change the world while the fake runs
//   FAKE_HELPER_LOG           a JSONL file: one line per request ({t, pid, m, p}) and per lifecycle event ({t, pid, event}); the
//                             `start` line lists leakedKeys: any CLAUDE*/ANTHROPIC_*, AI_AGENT, NODE_OPTIONS or DEBUG in its env
//
// World (every key optional)
//   build 'dev' | 'release' (dev)       helperVersion (default: the appVersion hello sends)   protocol (1)
//   responsibleSelf true | false | null (true)   features (['ping', 'quit', 'status'])
//   tcc {screenRecording, accessibility} ('denied')   secureInput (false)   fuses ('open')   peerRefusals (0)
//   crashOn "<method>#<n>" (exit 1 on this process's n-th call of method; "#*" every call)
//   hang "<method>" | ["<method>", …] (never answer)   oversizeOn "<method>" (answer with a frame header over the limit)
//   events [{ev, d}] (sent right after a successful hello)   emitOn {"<method>": [{ev, d}]} (sent after answering that method)
//   refuse true (close every connection unanswered, as for a peer
//   that fails the signature check, and count it in peerRefusals)   idleExitMs (30000)
//
// Like the real helper: one controller (a second connection's first request is answered `busy`, then closed); `hello` first (every
// other method but `quit` is `bad_request` before it); `responsibleSelf: false` refuses everything but hello and quit; `quit` answers
// and exits; with no controller for idleExitMs it removes its socket and exits; a frame over 32 MiB or not a JSON object closes the
// connection. Only the Phase A methods exist: hello, ping, status, quit.

import { appendFileSync, chmodSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import net from 'node:net';

const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const socketPath = process.env.MUXCODE_COMPUTER_SOCKET;
if (!socketPath) {
  process.stderr.write('fake-computer-helper: MUXCODE_COMPUTER_SOCKET is not set\n');
  process.exit(2);
}

const log = (entry) => {
  if (!process.env.FAKE_HELPER_LOG) return;
  try {
    appendFileSync(process.env.FAKE_HELPER_LOG, `${JSON.stringify({ t: Date.now(), pid: process.pid, ...entry })}\n`);
  } catch {
    // a test that removed its temp dir
  }
};

const world = () => {
  if (!process.env.FAKE_HELPER_WORLD) return {};
  try {
    const w = JSON.parse(readFileSync(process.env.FAKE_HELPER_WORLD, 'utf8'));
    return w && typeof w === 'object' ? w : {};
  } catch {
    return {};
  }
};

const encode = (body) => {
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return Buffer.concat([head, json]);
};

/** Frames out of a stream of chunks; null once the stream is broken (oversize, not JSON, not an object). */
const decoder = () => {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const out = [];
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0);
      if (n > MAX_FRAME_BYTES) return null;
      if (buf.length < 4 + n) break;
      let value;
      try {
        value = JSON.parse(buf.subarray(4, 4 + n).toString('utf8'));
      } catch {
        return null;
      }
      buf = buf.subarray(4 + n);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      out.push(value);
    }
    return out;
  };
};

let controller = null;
let refusals = 0;
let idleTimer = null;
const calls = new Map();

const cleanupAndExit = (code) => {
  try {
    if (lstatSync(socketPath).isSocket()) unlinkSync(socketPath);
  } catch {
    // already gone
  }
  log({ event: 'exit', code });
  process.exit(code);
};

const armIdle = () => {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!controller) cleanupAndExit(0);
  }, Number(world().idleExitMs ?? 30_000));
};

const listsMethod = (value, method) => value === method || (Array.isArray(value) && value.includes(method));

function answer(socket, state, frame) {
  if (typeof frame.id !== 'number') return;
  const id = frame.id;
  const m = typeof frame.m === 'string' ? frame.m : '';
  const p = frame.p && typeof frame.p === 'object' ? frame.p : {};
  const w = world();
  log({ m, p });

  const count = (calls.get(m) ?? 0) + 1;
  calls.set(m, count);
  if (typeof w.crashOn === 'string') {
    const [method, nth] = w.crashOn.split('#');
    if (method === m && (nth === '*' || Number(nth) === count)) {
      log({ event: 'crash', m, count });
      process.exit(1);   // no cleanup: a crash leaves its socket file behind, like the real thing
    }
  }
  if (listsMethod(w.hang, m)) return;
  if (w.oversizeOn === m) {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    socket.write(head);
    return;
  }

  const ok = (r = {}) => {
    socket.write(encode({ id, ok: true, r }));
    const after = w.emitOn && typeof w.emitOn === 'object' ? w.emitOn[m] : undefined;
    for (const e of Array.isArray(after) ? after : []) socket.write(encode({ ev: e.ev, d: e.d ?? {} }));
  };
  const fail = (code, message) => socket.write(encode({ id, ok: false, e: { code, message } }));
  const features = Array.isArray(w.features) ? w.features : ['ping', 'quit', 'status'];
  const responsibleSelf = w.responsibleSelf === undefined ? true : w.responsibleSelf;

  if (m !== 'hello' && m !== 'quit') {
    if (!m) return fail('bad_request', 'A request needs a method.');
    if (!state.helloDone) return fail('bad_request', 'Send hello first.');
    if (responsibleSelf === false) {
      return fail('not_authorized', 'The helper was started the wrong way, so macOS would charge its permissions to another app. MuxCode restarts it.');
    }
    if (!features.includes(m)) return fail('unknown_method', `This helper has no method ${m}.`);
  }

  switch (m) {
    case 'hello': {
      if (typeof p.protocol !== 'number' || !Number.isInteger(p.protocol)) return fail('bad_request', 'hello needs a numeric protocol.');
      if (typeof p.appVersion !== 'string' || !p.appVersion) return fail('bad_request', 'hello needs appVersion.');
      const helperVersion = typeof w.helperVersion === 'string' ? w.helperVersion : p.appVersion;
      const build = w.build === 'release' ? 'release' : 'dev';
      if (p.protocol !== 1) return fail('version', `MuxCode speaks helper protocol ${p.protocol}; this helper speaks 1.`);
      if (build === 'release' && p.appVersion !== helperVersion) {
        return fail('version', `This helper is version ${helperVersion} and MuxCode is ${p.appVersion}.`);
      }
      state.helloDone = true;
      ok({
        protocol: typeof w.protocol === 'number' ? w.protocol : 1,
        helperVersion, build, pid: process.pid, bundlePath: '/Applications/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app',
        responsibleSelf, features,
      });
      for (const e of Array.isArray(w.events) ? w.events : []) socket.write(encode({ ev: e.ev, d: e.d ?? {} }));
      return;
    }
    case 'ping':
      return ok();
    case 'status':
      return ok({
        screenRecording: w.tcc?.screenRecording ?? 'denied',
        accessibility: w.tcc?.accessibility ?? 'denied',
        secureInput: w.secureInput === true,
        fuses: w.fuses ?? 'open',
        peerRefusals: (Number(w.peerRefusals) || 0) + refusals,
      });
    case 'quit':
      ok();
      socket.end(() => cleanupAndExit(0));
      return;
    default:
      return fail('unknown_method', `This helper has no method ${m}.`);
  }
}

function busy(socket) {
  log({ event: 'busy' });
  const push = decoder();
  const timer = setTimeout(() => socket.destroy(), 2_000);
  socket.on('data', (chunk) => {
    const frames = push(chunk);
    const first = frames?.find((f) => typeof f.id === 'number');
    if (frames === null || first) {
      clearTimeout(timer);
      if (first) socket.write(encode({ id: first.id, ok: false, e: { code: 'busy', message: 'Another MuxCode is already connected to this helper.' } }));
      socket.end();
    }
  });
  socket.on('error', () => undefined);
}

const server = net.createServer((socket) => {
  if (world().refuse === true) {
    refusals += 1;
    log({ event: 'refused' });
    socket.destroy();
    return;
  }
  if (controller) return busy(socket);
  controller = socket;
  clearTimeout(idleTimer);
  log({ event: 'connect' });
  const state = { helloDone: false };
  const push = decoder();
  socket.on('data', (chunk) => {
    const frames = push(chunk);
    if (frames === null) {
      log({ event: 'bad_frame' });
      socket.destroy();
      return;
    }
    for (const frame of frames) answer(socket, state, frame);
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    if (controller !== socket) return;
    controller = null;
    log({ event: 'disconnect' });
    armIdle();
  });
});

try {
  if (lstatSync(socketPath).isSocket()) unlinkSync(socketPath);
} catch {
  // nothing there
}
server.listen(socketPath, () => {
  try {
    chmodSync(socketPath, 0o600);
  } catch {
    // best effort
  }
  // What reached this process's env that should not have (ARCHITECTURE §0 rule 3): main builds it with helperChildEnv(), which is
  // buildChildEnv() without the CLI's own two keys — the helper is not a CLI, so no CLAUDE* key at all belongs here.
  const leakedKeys = Object.keys(process.env).filter((k) => /^(CLAUDE|ANTHROPIC_)/.test(k) || ['AI_AGENT', 'NODE_OPTIONS', 'DEBUG'].includes(k));
  log({ event: 'start', leakedKeys });
  armIdle();
});
server.on('error', (e) => {
  process.stderr.write(`fake-computer-helper: ${e.message}\n`);
  process.exit(3);
});
process.on('SIGTERM', () => cleanupAndExit(0));
