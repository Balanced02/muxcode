// The mock's session windows (mock/windowsMock.ts, ARCHITECTURE §6 mock): main's bookkeeping without a second BrowserWindow.
import { describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import type { SessionCarry } from '@shared/sessionWindows';
import { createMockMux, MOCK_MAIN_CONVERSATION_ID } from '../../../src/renderer/src/mock/mockMux';

const id = MOCK_MAIN_CONVERSATION_ID;
const carry: SessionCarry = { v: 1, draft: 'Check the snapshot', attachments: [] };

describe('windows mock', () => {
  it('pops a session out once, opening its own tab in a plain browser, and says so', async () => {
    const opened: string[] = [];
    const mux = createMockMux({ scenario: 'running', openWindow: (url) => opened.push(url) });
    const events: MuxEvent[] = [];
    mux.onEvent((e) => events.push(e));

    expect(await mux.windows.popOut(id, { hash: `#/s/${id}/git`, carry })).toEqual({ opened: true });
    expect(opened).toEqual([`?popout=${id}&mock=running#/s/${id}/git`]);
    // As main lists it (windows/carry.ts waiting): a pop-out's carry waits until the window that holds the session takes it.
    expect(events.filter((e) => e.type === 'windows.changed')).toEqual([{ type: 'windows.changed', popped: [id], handover: [id], projects: [] }]);
    expect(await mux.windows.popOut(id)).toEqual({ opened: false, focused: true });   // already out: raised, never opened twice
    expect(opened).toHaveLength(1);
    expect(await mux.windows.list()).toEqual({ popped: [id], handover: [id], projects: [] });

    // Back in the main window, the carry waits for it, once.
    await mux.windows.dock(id);
    expect(await mux.windows.list()).toEqual({ popped: [], handover: [id], projects: [] });
    expect(await mux.windows.takeCarry(id)).toEqual(carry);
    expect(await mux.windows.takeCarry(id)).toBeNull();
    expect(await mux.windows.list()).toEqual({ popped: [], handover: [], projects: [] });
  });

  it('refuses what main refuses, and opens nothing where there is no second window', async () => {
    const mux = createMockMux();
    await expect(mux.windows.popOut('conv-nope')).rejects.toThrow();
    await expect(mux.windows.popOut(id, { carry: { v: 1 } as never })).rejects.toThrow('Bad session carry');
    await expect(mux.windows.stash(id, { v: 1, draft: 3 } as never)).rejects.toThrow('Bad session carry');
    expect(await mux.windows.popOut(id)).toEqual({ opened: true });   // no openWindow: the bookkeeping only
    expect(await mux.terminal.adopt(id)).toEqual([]);
  });

  it('a stash waits for nobody (the page that stashed holds the session), as in main', async () => {
    const mux = createMockMux();
    await mux.windows.stash(id, carry);
    expect(await mux.windows.list()).toEqual({ popped: [], handover: [], projects: [] });
    expect(await mux.windows.takeCarry(id)).toEqual(carry);
  });

  it('archiving, deleting or removing the project of a session that is out closes its window and drops its carry (main\'s closeFor)', async () => {
    const mux = createMockMux({ scenario: 'running' });
    const events: MuxEvent[] = [];
    mux.onEvent((e) => events.push(e));
    await mux.windows.popOut(id, { carry });
    events.length = 0;
    await mux.conversations.archive(id);
    expect(await mux.windows.list()).toEqual({ popped: [], handover: [], projects: [] });
    expect(events.filter((e) => e.type === 'windows.changed')).toEqual([{ type: 'windows.changed', popped: [], handover: [], projects: [] }]);
    // Restored: it is in the main window, not out (its row no longer says "In its own window"), and nothing of the carry comes back.
    await mux.conversations.unarchive(id);
    expect(await mux.windows.list()).toEqual({ popped: [], handover: [], projects: [] });
    expect(await mux.windows.takeCarry(id)).toBeNull();

    await mux.windows.popOut(id);
    await mux.conversations.remove(id, { transcripts: false });
    expect((await mux.windows.list()).popped).toEqual([]);

    const other = createMockMux({ scenario: 'running' });
    const summaries = await other.projects.summaries();
    const conversation = summaries.find((x) => x.conversation.id !== id)!.conversation;
    await other.windows.popOut(conversation.id);
    await other.projects.remove(conversation.projectId);
    expect((await other.windows.list()).popped).toEqual([]);
  });

  it("opens a project in its own tab in a plain browser, once, with its carries, and removing it closes it (main's closeForProject)", async () => {
    const opened: string[] = [];
    const mux = createMockMux({ scenario: 'running', openWindow: (url) => opened.push(url) });
    const summaries = await mux.projects.summaries();
    const project = summaries.find((x) => x.conversation.id === id)!.conversation.projectId;
    const events: MuxEvent[] = [];
    mux.onEvent((e) => events.push(e));
    expect(await mux.windows.popOutProject(project, { hash: `#/s/${id}/git`, carries: { [id]: carry } })).toEqual({ opened: true });
    expect(opened).toEqual([`?project=${project}&mock=running#/s/${id}/git`]);
    expect(events.filter((e) => e.type === 'windows.changed').at(-1)).toEqual({ type: 'windows.changed', popped: [], handover: [id], projects: [project] });
    expect(await mux.windows.popOutProject(project)).toEqual({ opened: false, focused: true });
    await expect(mux.windows.popOutProject(project, { carries: { [id]: { v: 2 } as never } })).resolves.toEqual({ opened: false, focused: true });
    expect(await mux.windows.takeCarry(id)).toEqual(carry);
    expect(await mux.windows.dockProject(project)).toEqual({});
    expect((await mux.windows.list()).projects).toEqual([]);
    await mux.windows.popOutProject(project);
    await mux.projects.remove(project);
    expect((await mux.windows.list()).projects).toEqual([]);
  });
});
