// Mock: windows.* (session windows, ARCHITECTURE §4 `windows`, §6 mock). There is no second BrowserWindow in a browser, so this keeps the
// bookkeeping main keeps — which sessions are out, which carry waits — and emits `windows.changed` like main does. In a plain browser
// `openWindow` (lib/api.ts) opens `?popout=<id>&mock=<scenario>#/s/<id>` in a tab of its own: a separate mock world, but enough to see
// and screenshot a session window's layout. Without it (tests, the Electron preview mock) nothing opens.

import type { MuxApi } from '@shared/ipc';
import { parseSessionCarry, sessionRouteHash, type SessionCarry } from '@shared/sessionWindows';
import type { MockContext } from './context';

export function createWindowsMock(ctx: MockContext): MuxApi['windows'] {
  const popped = new Set<string>();
  const carries = new Map<string, SessionCarry>();
  const list = () => ({ popped: [...popped], handover: [...carries.keys()].filter((id) => !popped.has(id)) });
  const changed = () => ctx.emit({ type: 'windows.changed', ...list() });

  return {
    popOut: (conversationId, opts) => {
      const c = ctx.findConversation(conversationId);
      if (c.archived) return ctx.fail('An archived session cannot open in a window of its own');
      if (popped.has(c.id)) return ctx.reply({ opened: false, focused: true });
      if (opts?.carry !== undefined) {
        const carry = parseSessionCarry(opts.carry);
        if (!carry) return ctx.fail('Bad session carry');
        carries.set(c.id, carry);
      }
      popped.add(c.id);
      const e = encodeURIComponent;
      const scenario = ctx.options.scenario ?? 'default';
      ctx.options.openWindow?.(`?popout=${e(c.id)}&mock=${e(scenario)}${sessionRouteHash(c.id, opts?.hash)}`);
      changed();
      return ctx.reply({ opened: true });
    },
    dock: (conversationId) => {
      const c = ctx.findConversation(conversationId);
      if (popped.delete(c.id)) changed();
      return ctx.reply(undefined);
    },
    focus: (conversationId) => {
      ctx.findConversation(conversationId);
      return ctx.reply(true);
    },
    showMain: () => ctx.reply(undefined),
    list: () => ctx.reply(list()),
    stash: (conversationId, carry) => {
      const c = ctx.findConversation(conversationId);
      const parsed = parseSessionCarry(carry);
      if (!parsed) return ctx.fail('Bad session carry');
      carries.set(c.id, parsed);
      return ctx.reply(undefined);
    },
    takeCarry: (conversationId) => {
      const carry = carries.get(conversationId) ?? null;
      carries.delete(conversationId);
      return ctx.reply(carry);
    },
    setEdited: () => ctx.reply(undefined),
    keepOpen: () => ctx.reply(undefined),
  };
}
