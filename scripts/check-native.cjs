#!/usr/bin/env node
// Verifies that node-pty loads under the current runtime ABI and can spawn a process.
// Run under Electron's Node:  ELECTRON_RUN_AS_NODE=1 ./node_modules/.bin/electron scripts/check-native.cjs
'use strict';

const runtime = process.versions.electron
  ? `electron ${process.versions.electron} (node ${process.versions.node}, modules ${process.versions.modules})`
  : `node ${process.versions.node} (modules ${process.versions.modules})`;

let pty;
try {
  pty = require('node-pty');
} catch (err) {
  console.error(`[check-native] FAILED to load node-pty under ${runtime}:`, err && err.message);
  process.exit(1);
}

console.log(`[check-native] node-pty loaded under ${runtime}`);

let output = '';
const term = pty.spawn('/bin/echo', ['muxcode-pty-ok'], {
  name: 'xterm-256color',
  cols: 80,
  rows: 24,
  cwd: process.cwd(),
  env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME || '/tmp', TERM: 'xterm-256color' },
});

const timer = setTimeout(() => {
  console.error('[check-native] FAILED: timed out waiting for pty exit');
  try { term.kill(); } catch {}
  process.exit(1);
}, 10000);

term.onData((d) => { output += d; });
term.onExit(({ exitCode, signal }) => {
  clearTimeout(timer);
  const text = output.trim();
  console.log(`[check-native] pty output: ${JSON.stringify(text)} exitCode=${exitCode} signal=${signal}`);
  if (text.includes('muxcode-pty-ok') && exitCode === 0) {
    console.log('[check-native] OK');
    process.exit(0);
  }
  console.error('[check-native] FAILED: unexpected output or exit code');
  process.exit(1);
});
