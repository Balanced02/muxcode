#!/usr/bin/env node
// fake-claude-interactive.mjs: the interactive (TUI) stand-in of the fake CLI, for terminal tests (docs/ARCHITECTURE.md §5.9, §7).
//
// fake-claude.mjs dispatches here when it gets none of --input-format stream-json, -p/--print, --version or a subcommand
// (auth …), i.e. for the argv TerminalManager builds with terminalArgs(). Running this file directly does the same (it loads
// fake-claude.mjs, which calls back). It reuses fake-claude.mjs's profile resolution and real-profile guard, the resume/fork rules
// (TF 3.3, 3.4), the turn engine and the scenarios, so transcripts, limit records and sessions/<pid>.json match the other modes.
// It is line based: no raw mode and no screen drawing; a pty's line discipline does the editing and the echo.
//
// Screen
//   Claude Code v2.1.273 (fake interactive)
//   <email | Not logged in> · <model> · <cwd>
//   config: CLAUDE_CONFIG_DIR=<dir>          | config: default profile (CLAUDE_CONFIG_DIR unset)
//   resume: <--resume value>[ (fork)]         | resume: none (new session)
//   settings: <--settings value>              (only when given)
//   term: TERM=<value|unset> COLORTERM=<value|unset> MUXCODE_SESSION_ID=<value|unset>[ <cols>x<rows> on a tty]
//   session <sid>
//   >
// Input
//   One prompt per line. When stdin is not a tty the line is echoed after the prompt (a pty echoes by itself).
//   "exit", "/exit", "/quit" or EOF exit 0. SIGHUP exits 129, SIGTERM 143, SIGINT 130; sessions/<pid>.json is removed on every exit.
//   A pty resize prints "[resized <cols>x<rows>]".
// Turns
//   Each prompt appends the user record and the reply records to <config>/projects/<slug(realpath cwd)>/<sid>.jsonl with
//   entrypoint "cli" (the env's CLAUDE_CODE_ENTRYPOINT wins when set). The reply prints as "⏺ Echo: <prompt>". The scenario
//   (<config>/.fake-scenario, else FAKE_CLAUDE_SCENARIO) applies: limit_on_first_turn / limit_after_n append the TF 4.2 limit
//   record (isApiErrorMessage + quotaLimits; errorDetails for FAKE_CLAUDE_LIMIT_TYPE=seven_day_overage_included) and print its
//   text; permission asks "Do you want to create fake-output.txt?" (1/y allows); auth_failed prints the /login error; slow streams.

import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

/**
 * @param {ReturnType<any>} args  parsed argv from fake-claude.mjs (parseArgs)
 * @param {object} fake           internals of fake-claude.mjs: VERSION, sessionOptions, resolveSession, notFoundExit,
 *                                registerLiveSession, loadAccount, Engine, out, finish
 */
export function runInteractive(args, fake) {
  const { VERSION, sessionOptions, resolveSession, notFoundExit, registerLiveSession, loadAccount, Engine, out, finish } = fake;
  const env = process.env;
  const opts = sessionOptions(args, 'cli');
  if (!opts) return finish(1);
  opts.stdioPermissions = true; // the TUI asks the human directly
  const resolved = resolveSession(args, opts);
  if (resolved.exit) return finish(resolved.exit);
  if (!resolved.session) return notFoundExit(resolved.notFound, false);
  const S = resolved.session;
  registerLiveSession(S, 'interactive');
  const acct = loadAccount();

  const tty = !!process.stdout.isTTY;
  const configLine = Object.prototype.hasOwnProperty.call(env, 'CLAUDE_CONFIG_DIR')
    ? `config: CLAUDE_CONFIG_DIR=${env.CLAUDE_CONFIG_DIR === '' ? '"" (empty)' : env.CLAUDE_CONFIG_DIR}`
    : 'config: default profile (CLAUDE_CONFIG_DIR unset)';
  const resumeValue = args.get('--resume', '-r');
  const resumeLine = resumeValue !== undefined
    ? `resume: ${resumeValue}${args.has('--fork-session') ? ' (fork)' : ''}`
    : 'resume: none (new session)';
  const settings = args.get('--settings');
  const size = tty ? ` ${process.stdout.columns}x${process.stdout.rows}` : '';
  const show = (k) => `${k}=${env[k] ?? 'unset'}`;
  out(
    [
      `Claude Code v${VERSION} (fake interactive)`,
      `${acct.oauthLoggedIn ? acct.oa.emailAddress : 'Not logged in'} · ${S.model} · ${S.cwd}`,
      configLine,
      resumeLine,
      ...(settings !== undefined ? [`settings: ${settings}`] : []),
      `term: ${show('TERM')} ${show('COLORTERM')} ${show('MUXCODE_SESSION_ID')}${size}`,
      `session ${S.sid}`,
      '',
      '> ',
    ].join('\n'),
  );
  if (tty) process.stdout.on('resize', () => out(`\n[resized ${process.stdout.columns}x${process.stdout.rows}]\n> `));

  // Every input line is consumed in order, by the prompt loop or by a pending permission question.
  const lines = [];
  let lineWaiter = null;
  let eof = false;
  const nextLine = () =>
    new Promise((resolve) => {
      if (lines.length) return resolve(lines.shift());
      if (eof) return resolve(null);
      lineWaiter = resolve;
    });
  const host = {
    emit(frame) {
      if (frame.type === 'assistant') {
        for (const b of frame.message.content) {
          if (b.type === 'text') out(frame.error ? `  ⎿  ${b.text}\n` : `⏺ ${b.text}\n`);
          if (b.type === 'tool_use') out(`⏺ ${b.name}(${b.input?.file_path ?? ''})\n`);
        }
      } else if (frame.type === 'system' && frame.subtype === 'permission_denied') {
        out(`  ⎿  Denied: ${frame.message}\n`);
      } else if (frame.type === 'user' && Array.isArray(frame.message?.content)) {
        for (const b of frame.message.content) if (b.type === 'tool_result' && !b.is_error) out(`  ⎿  ${b.content}\n`);
      }
    },
    async askPermission(turn) {
      out('\nDo you want to create fake-output.txt?\n❯ 1. Yes\n  2. No\n');
      const line = await Promise.race([nextLine(), new Promise((resolve) => turn.onAbort(() => resolve(null)))]);
      if (line == null) return { cancelled: true };
      return /^(1|y|yes)$/i.test(line.trim()) ? { behavior: 'allow' } : { behavior: 'deny', message: 'User denied' };
    },
  };
  const engine = new Engine(S, host, args);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!process.stdin.isTTY) out(`${line}\n`);
    if (lineWaiter) {
      const w = lineWaiter;
      lineWaiter = null;
      w(line);
    } else lines.push(line);
  });
  rl.on('close', () => {
    eof = true;
    if (lineWaiter) {
      const w = lineWaiter;
      lineWaiter = null;
      w(null);
    }
  });
  (async () => {
    for (;;) {
      const line = await nextLine();
      if (line == null) return finish(0);
      const t = line.trim();
      if (!t) {
        out('> ');
        continue;
      }
      if (t === 'exit' || t === '/exit' || t === '/quit') return finish(0);
      await engine.runTurn({ type: 'user', message: { role: 'user', content: t } });
      out('\n> ');
    }
  })();
}

// Run directly: fake-claude.mjs parses argv, applies the guard and dispatches back to runInteractive().
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void import('./fake-claude.mjs');
}
