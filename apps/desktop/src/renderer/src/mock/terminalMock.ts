// Mock: terminal.* (terminal dock + Terminal tab). Owner after renderer-foundation: renderer-panels.
// No real shell: a tiny line editor that echoes input and answers a few commands (help, ls, pwd, git status, clear, exit).
// The design session ("Carer home layout pass") starts with the A SrMh4 dock output. A `claude` terminal prints a TUI-like banner
// and, when the session's account is limited, emits terminal.limit (the dock's Switch account banner). Placeholder paths only.

import type { MuxApi } from '@shared/ipc';
import { GROK_NO_TERMINAL, latestSegmentOf, providerOf } from '@shared/providers';
import type { MockContext } from './context';
import { MOCK_MAIN_CONVERSATION_ID } from './data';

const ESC = '\x1b[';
const PROMPT = `${ESC}1;38;2;217;119;87m❯${ESC}0m `;
const dim = (s: string) => `${ESC}2m${s}${ESC}0m`;
const green = (s: string) => `${ESC}32m${s}${ESC}0m`;
const red = (s: string) => `${ESC}31m${s}${ESC}0m`;
const grey = (s: string) => `${ESC}90m${s}${ESC}0m`;
const white = (s: string) => `${ESC}37m${s}${ESC}0m`;

interface MockTerminal {
  conversationId: string;
  kind: 'shell' | 'claude';
  line: string;
  cwd: string;
}

export function createTerminalMock(ctx: MockContext): MuxApi['terminal'] {
  const terminals = new Map<string, MockTerminal>();
  const out = (terminalId: string, data: string) => {
    if (terminals.has(terminalId)) ctx.emit({ type: 'terminal.data', terminalId, data });
  };

  const aliasOf = (conversationId: string) => {
    const c = ctx.data.conversations.find((x) => x.id === conversationId);
    return c ? ctx.accountById(ctx.currentAccountId(c))?.alias ?? 'claude' : 'claude';
  };

  const shellBanner = (t: MockTerminal) => {
    if (t.conversationId !== MOCK_MAIN_CONVERSATION_ID) return PROMPT;
    return [
      `${PROMPT}npm run test -- CarerHome`,
      '',
      green('PASS  __tests__/CarerHome.test.tsx'),
      grey('  ✓ renders greeting and avatar (24 ms)'),
      grey('  ✓ truncates long carer names (9 ms)'),
      red('  ✕ matches compact snapshot (31 ms)'),
      '',
      white('Tests:  1 failed, 2 passed, 3 total'),
      dim('Time:   1.84 s'),
      '',
      `${PROMPT}claude fix-snapshot --workspace harbor`,
      dim(`Running as ${aliasOf(t.conversationId)} · session 4f21`),
      PROMPT,
    ].join('\r\n');
  };

  const run = (terminalId: string, t: MockTerminal, command: string) => {
    const cmd = command.trim();
    const reply = (lines: string[]) => out(terminalId, `${lines.length ? `${lines.join('\r\n')}\r\n` : ''}${t.kind === 'claude' ? '> ' : PROMPT}`);
    if (t.kind === 'claude') {
      if (cmd === '/exit' || cmd === 'exit') return exit(terminalId, 0);
      return reply(cmd ? ['', `${ESC}38;2;217;119;87m⏺${ESC}0m This is the mock Claude TUI; nothing is sent anywhere.`, ''] : []);
    }
    const files = ctx.gitStatus(t.cwd);
    switch (cmd.split(/\s+/)[0]) {
      case '':
        return reply([]);
      case 'help':
        return reply([dim('mock shell: help, ls, pwd, git status, clear, exit')]);
      case 'pwd':
        return reply([t.cwd]);
      case 'ls':
        return reply(['README.md  __tests__  app.json  package.json  src  tsconfig.json']);
      case 'clear':
        return out(terminalId, `${ESC}2J${ESC}H${PROMPT}`);
      case 'exit':
        return exit(terminalId, 0);
      case 'git':
        if (cmd === 'git status') {
          return reply([
            `On branch ${files.branch ?? 'main'}`,
            files.files.length ? 'Changes not staged for commit:' : 'nothing to commit, working tree clean',
            ...files.files.map((f) => red(`\t${f.status === 'A' || f.status === '?' ? 'new file' : 'modified'}:   ${f.path}`)),
          ]);
        }
        return reply([`git: '${cmd.slice(4)}' is not available in the mock shell`]);
      default:
        return reply([`zsh: command not found: ${cmd.split(/\s+/)[0]}`]);
    }
  };

  const exit = (terminalId: string, exitCode: number) => {
    if (!terminals.delete(terminalId)) return;
    ctx.emit({ type: 'terminal.exit', terminalId, exitCode });
  };

  return {
    open: (conversationId, opts) => {
      const c = ctx.findConversation(conversationId);
      const kind = opts?.kind ?? 'shell';
      // Like main's TerminalManager: a Grok session (its latest segment, or its account) has no Claude TUI (D18).
      if (kind === 'claude' && (providerOf(latestSegmentOf(c.segments)) !== 'claude' || providerOf(ctx.accountById(ctx.currentAccountId(c))) !== 'claude')) {
        return ctx.fail(GROK_NO_TERMINAL);
      }
      if (kind === 'claude' && [...terminals.values()].some((t) => t.conversationId === conversationId && t.kind === 'claude')) {
        return ctx.fail('A Claude terminal is already open for this session');
      }
      const terminalId = `term-${ctx.uuid().slice(0, 8)}`;
      const t: MockTerminal = { conversationId, kind, line: '', cwd: c.cwd };
      terminals.set(terminalId, t);
      // A command typed in for the owner (terminal.open `initialInput`): on the prompt line, not run (main refuses control characters),
      // then terminal.typedIn, as main says once the shell's line editor took it.
      const typed = kind === 'shell' && typeof opts?.initialInput === 'string' && !/[\u0000-\u001f\u007f]/.test(opts.initialInput) ? opts.initialInput : '';
      setTimeout(() => {
        if (!terminals.has(terminalId)) return;
        if (kind === 'shell') {
          out(terminalId, typed ? PROMPT : shellBanner(t));
          if (typed) {
            t.line = typed;
            out(terminalId, typed);
            ctx.emit({ type: 'terminal.typedIn', terminalId, typed: true });
          }
          return;
        }
        out(terminalId, [
          `${ESC}38;2;217;119;87m✻${ESC}0m ${ESC}1mWelcome to Claude Code${ESC}0m ${dim('(mock)')}`,
          '',
          dim(`  cwd: ${c.cwd}`),
          dim(`  account: ${aliasOf(conversationId)}`),
          '',
          '> ',
        ].join('\r\n'));
        const live = ctx.data.live.get(conversationId);
        if (live?.limit) ctx.emit({ type: 'terminal.limit', terminalId, conversationId, block: live.limit });
      }, 60);
      return ctx.reply({ terminalId });
    },
    write: (terminalId, data) => {
      const t = terminals.get(terminalId);
      if (!t || data.startsWith('\x1b')) return ctx.reply(undefined);   // arrows, function keys: no line editing in the mock
      for (const ch of data) {
        if (ch === '\r' || ch === '\n') {
          out(terminalId, '\r\n');
          const line = t.line;
          t.line = '';
          run(terminalId, t, line);
        } else if (ch === '\x7f' || ch === '\b') {
          if (t.line) {
            t.line = t.line.slice(0, -1);
            out(terminalId, '\b \b');
          }
        } else if (ch === '\x03') {
          t.line = '';
          out(terminalId, `^C\r\n${t.kind === 'claude' ? '> ' : PROMPT}`);
        } else if (ch === '\x04') {
          if (!t.line) exit(terminalId, 0);
        } else if (ch >= ' ') {
          t.line += ch;
          out(terminalId, ch);
        }
      }
      return ctx.reply(undefined);
    },
    resize: () => ctx.reply(undefined),
    close: (terminalId) => {
      // A closed pty dies from SIGHUP: no exit code (TerminalManager reports null for a signal).
      if (terminals.delete(terminalId)) ctx.emit({ type: 'terminal.exit', terminalId, exitCode: null });
      return ctx.reply(undefined);
    },
    // Every mock window is its own world (windowsMock.ts): no terminal is ever left for another one to take over.
    adopt: (conversationId) => {
      ctx.findConversation(conversationId);
      return ctx.reply([]);
    },
  };
}
