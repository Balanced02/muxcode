// Mock: windows.* (session and project windows, ARCHITECTURE §4 `windows`, §6 mock). There is no second BrowserWindow in a browser, so
// this keeps the bookkeeping main keeps — which sessions and projects are out, which carry waits — and emits `windows.changed` like main
// does. In a plain browser `openWindow` (lib/api.ts) opens `?popout=<id>&mock=<scenario>#/s/<id>` (a project's
// `?project=<id>&mock=<scenario>#/w/<id>`) in a tab of its own: a separate mock world, but enough to see and screenshot the window's
// layout. Without it (tests, the Electron preview mock) nothing opens.

import type { MuxApi } from '@shared/ipc';
import { parseProjectCarries, parseSessionCarry, projectRouteHash, sessionRouteHash, type SessionCarry } from '@shared/sessionWindows';
import type { MockContext } from './context';

export interface WindowsMock {
  windows: MuxApi['windows'];
  /**
   * The session was archived or deleted (main's WindowsBinding.closeFor, which archive, remove and project removal call): it is no longer
   * out, and its carry goes. Every window hears windows.changed.
   */
  closeFor(conversationId: string): void;
  /** The project was removed (main's closeForProject): it is no longer out. */
  closeForProject(projectId: string): void;
}

export function createWindowsMock(ctx: MockContext): WindowsMock {
  const popped = new Set<string>();
  const projects = new Set<string>();
  /** A carry, and whether it is a stash (`stashed`: the page that stashed it holds the session, so it waits for nobody, as in main). */
  const carries = new Map<string, { carry: SessionCarry; stashed?: true }>();
  // Main's rule (windows/carry.ts waiting): every carry waits but a stash whose window still holds its session. A mock world is one
  // page, and the page that stashed holds the session for as long as it is there, so a stash never waits here; a pop-out's carry does
  // until it is taken.
  const list = () => ({ popped: [...popped], handover: [...carries].filter(([, c]) => !c.stashed).map(([id]) => id), projects: [...projects] });
  const changed = () => ctx.emit({ type: 'windows.changed', ...list() });

  const windows: MuxApi['windows'] = {
    popOut: (conversationId, opts) => {
      const c = ctx.findConversation(conversationId);
      if (c.archived) return ctx.fail('An archived session cannot open in a window of its own');
      if (popped.has(c.id)) return ctx.reply({ opened: false, focused: true });
      if (opts?.carry !== undefined) {
        const carry = parseSessionCarry(opts.carry);
        if (!carry) return ctx.fail('Bad session carry');
        carries.set(c.id, { carry });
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
      return ctx.reply({});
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
      carries.set(c.id, { carry: parsed, stashed: true });
      return ctx.reply(undefined);
    },
    takeCarry: (conversationId) => {
      const held = carries.get(conversationId);
      carries.delete(conversationId);
      if (held && !held.stashed) changed();
      return ctx.reply(held?.carry ?? null);
    },
    setEdited: () => ctx.reply(undefined),
    setInterruptible: () => ctx.reply(undefined),
    keepOpen: () => ctx.reply(undefined),
    popOutProject: (projectId, opts) => {
      const p = ctx.findProject(projectId);
      if (projects.has(p.id)) return ctx.reply({ opened: false, focused: true });
      if (opts?.carries !== undefined) {
        const parsed = parseProjectCarries(opts.carries);
        if (!parsed) return ctx.fail('Bad project carries');
        for (const [id, carry] of Object.entries(parsed)) carries.set(id, { carry });
      }
      projects.add(p.id);
      const e = encodeURIComponent;
      const scenario = ctx.options.scenario ?? 'default';
      const inProject = (id: string) => ctx.data.conversations.some((c) => c.id === id && c.projectId === p.id);
      ctx.options.openWindow?.(`?project=${e(p.id)}&mock=${e(scenario)}${projectRouteHash(p.id, opts?.hash, inProject)}`);
      changed();
      return ctx.reply({ opened: true });
    },
    dockProject: (projectId) => {
      const p = ctx.findProject(projectId);
      if (projects.delete(p.id)) changed();
      return ctx.reply({});
    },
    focusProject: (projectId) => {
      ctx.findProject(projectId);
      return ctx.reply(true);
    },
  };

  return {
    windows,
    closeFor(conversationId) {
      const out = popped.delete(conversationId);
      const listed = carries.has(conversationId) && !carries.get(conversationId)!.stashed;
      carries.delete(conversationId);
      if (out || listed) changed();
    },
    closeForProject(projectId) {
      if (projects.delete(projectId)) changed();
    },
  };
}
