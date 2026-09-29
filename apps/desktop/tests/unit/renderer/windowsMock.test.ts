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
    expect(events.filter((e) => e.type === 'windows.changed')).toEqual([{ type: 'windows.changed', popped: [id], handover: [] }]);
    expect(await mux.windows.popOut(id)).toEqual({ opened: false, focused: true });   // already out: raised, never opened twice
    expect(opened).toHaveLength(1);
    expect(await mux.windows.list()).toEqual({ popped: [id], handover: [] });

    // Back in the main window, the carry waits for it, once.
    await mux.windows.dock(id);
    expect(await mux.windows.list()).toEqual({ popped: [], handover: [id] });
    expect(await mux.windows.takeCarry(id)).toEqual(carry);
    expect(await mux.windows.takeCarry(id)).toBeNull();
    expect(await mux.windows.list()).toEqual({ popped: [], handover: [] });
  });

  it('refuses what main refuses, and opens nothing where there is no second window', async () => {
    const mux = createMockMux();
    await expect(mux.windows.popOut('conv-nope')).rejects.toThrow();
    await expect(mux.windows.popOut(id, { carry: { v: 1 } as never })).rejects.toThrow('Bad session carry');
    await expect(mux.windows.stash(id, { v: 1, draft: 3 } as never)).rejects.toThrow('Bad session carry');
    expect(await mux.windows.popOut(id)).toEqual({ opened: true });   // no openWindow: the bookkeeping only
    expect(await mux.terminal.adopt(id)).toEqual([]);
  });
});
