// @vitest-environment jsdom
// Composer (DESIGN §4): ↵ sends / ⇧↵ newline, @ mention popover over files.search inserting a file chip, chips sent as trailing
// @-mentions, stop while running (esc interrupts), disabled when the account can't take requests, ↑ / ↓ prompt history.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState, PromptHistoryEntry, QueuedMessage, SlashCommandInfo } from '@shared/models';
import { Composer, activeMention } from '../../../../src/renderer/src/components/session/Composer';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { ACCOUNTS, HARBOR, installDomShims, resetSessionStore } from './fixtures';

beforeAll(installDomShims);
beforeEach(() => resetSessionStore());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CONV = 'conv-carer-home';
const textarea = () => screen.getByRole('textbox', { name: 'Message Claude' }) as HTMLTextAreaElement;
const type = (value: string) => {
  const el = textarea();
  fireEvent.change(el, { target: { value } });
  el.setSelectionRange(value.length, value.length);
};

describe('Composer', () => {
  it('finds the mention being typed before the caret', () => {
    expect(activeMention('Check @car', 10)).toEqual({ start: 6, query: 'car' });
    expect(activeMention('@', 1)).toEqual({ start: 0, query: '' });
    expect(activeMention('mail alex@example', 17)).toBeNull();
    expect(activeMention('done @src/a.ts ', 15)).toBeNull();
  });

  it('@ mention: files.search popover, ↵ inserts a file chip, and the chip is sent as a trailing mention', async () => {
    const search = vi.spyOn(api.files, 'search');
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} repoName="harbor" branch="feature/carer-home" />);

    type('Check spacing in @screens/car');
    const option = await screen.findByRole('option', { name: /CarerHome\.tsx/ });
    expect(search).toHaveBeenCalledWith(HARBOR, 'screens/car', 8);
    expect(option.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(textarea(), { key: 'Enter' });
    const chip = await screen.findByTestId('composer-chip');
    expect(chip.textContent).toBe('CarerHome.tsx');
    expect(chip.getAttribute('title')).toBe('src/screens/CarerHome.tsx');
    expect(textarea().value).toBe('Check spacing in ');
    expect(send).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('option')).toBeNull());

    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(send).toHaveBeenCalledWith(CONV, 'Check spacing in\n\n@src/screens/CarerHome.tsx');
    expect(textarea().value).toBe('');
    expect(screen.queryByTestId('composer-chip')).toBeNull();
  });

  it('the @ button inserts "@" and opens the file list; esc closes it without interrupting', async () => {
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    type('Look at');
    fireEvent.click(screen.getByRole('button', { name: 'Mention a file' }));
    await waitFor(() => expect(textarea().value).toBe('Look at @'));
    const options = await screen.findAllByRole('option');
    expect(within(screen.getByRole('listbox', { name: 'Files' })).getAllByRole('option')).toEqual(options);
    expect(options.map((o) => o.textContent)).toContain('package.json');   // top-level files before a query is typed
    fireEvent.keyDown(textarea(), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox', { name: 'Files' })).toBeNull());
    expect(interrupt).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea(), { key: 'Escape' });
    expect(interrupt).toHaveBeenCalledWith(CONV);
  });

  it('/clear with chips clears the context and carries the rest of the message, chips and all', async () => {
    // Every other native command is gated on an empty chip list, because "@src/app.ts /model opus" is a message, not a command.
    // /clear is the exception: the rest of the line IS a message and the chips belong to it. Gated, the whole thing went to the CLI
    // verbatim — clearing the CLI's context while MuxCode's record did not follow, which is the drift §5.8d exists to prevent.
    const clearContext = vi.spyOn(api.conversations, 'clearContext').mockResolvedValue(undefined);
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} repoName="harbor" branch="feature/carer-home" />);

    type('/clear check spacing in @screens/car');
    await screen.findByRole('option', { name: /CarerHome\.tsx/ });   // the mention popover, not the "/" menu: the caret left the first word
    fireEvent.keyDown(textarea(), { key: 'Enter' });                 // ↵ on the mention option inserts the chip
    await screen.findByTestId('composer-chip');
    expect(textarea().value).toBe('/clear check spacing in ');

    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(clearContext).toHaveBeenCalledWith(CONV, { message: 'check spacing in\n\n@src/screens/CarerHome.tsx' });
    expect(send).not.toHaveBeenCalled();                            // it rode with the clear, not as a separate turn
    expect(textarea().value).toBe('');
    expect(screen.queryByTestId('composer-chip')).toBeNull();       // and the chips went with it
  });

  it('removes a chip with its × button', async () => {
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    type('@screens/car');
    await screen.findByRole('option', { name: /CarerHome\.tsx/ });
    fireEvent.keyDown(textarea(), { key: 'Tab' });
    fireEvent.click(await screen.findByRole('button', { name: 'Remove CarerHome.tsx' }));
    expect(screen.queryByTestId('composer-chip')).toBeNull();
  });

  it('⇧↵ keeps typing, ↵ on an empty composer leaves the key to a waiting permission prompt', () => {
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} awaitingPermission />);
    type('line one');
    const shift = fireEvent.keyDown(textarea(), { key: 'Enter', shiftKey: true });
    expect(shift).toBe(true);   // not prevented: the newline goes in
    type('');
    expect(fireEvent.keyDown(textarea(), { key: 'Enter' })).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('onEscape (Mission Control\'s reply box): esc calls it and never interrupts, even while running; the embedded layout drops the column', () => {
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    const onEscape = vi.fn();
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running layout="embedded" onEscape={onEscape} />);
    expect(screen.getByTestId('composer').className).toBe('w-full shrink-0');
    type('Half a thought');
    const esc = fireEvent.keyDown(textarea(), { key: 'Escape' });
    expect(esc).toBe(false);                               // claimed: R3 Esc-back does not also run
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(interrupt).not.toHaveBeenCalled();
    expect(textarea().value).toBe('Half a thought');       // the draft stays
  });

  it('while the process is still starting it queues, but offers no Stop and esc stops nothing: no turn runs yet (§5.8)', () => {
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running canStop={false} />);
    expect(screen.getByRole('button', { name: 'Queue message' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    type('Half a thought');
    fireEvent.keyDown(textarea(), { key: 'Escape' });
    expect(interrupt).not.toHaveBeenCalled();
    expect(textarea().value).toBe('Half a thought');
  });

  it('shows stop while running and is disabled with the reason as placeholder when the account is limited', () => {
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    const { rerender } = render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(interrupt).toHaveBeenCalledWith(CONV);
    rerender(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} disabledReason="claude-work isn't available — switch account to continue" />);
    expect(textarea().disabled).toBe(true);
    expect(textarea().placeholder).toBe("claude-work isn't available — switch account to continue");
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('composer-account').textContent).toBe('claude-work');
  });

  it('takes the focus once for a focusComposer request for its session (a new session), not for another session', async () => {
    const other = document.createElement('button');
    document.body.appendChild(other);
    try {
      other.focus();
      useUiStore.getState().focusComposer('conv-elsewhere');
      const first = render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
      await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(document.activeElement).toBe(other);
      first.unmount();

      useUiStore.getState().focusComposer(CONV);   // requested before the composer mounts (create → navigate)
      const second = render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
      await waitFor(() => expect(document.activeElement).toBe(textarea()));
      // The composer hands esc / empty ↵ to a waiting permission prompt; other fields don't (PermissionPrompt).
      expect(textarea().getAttribute('data-permission-keys')).toBe('composer');
      second.unmount();

      // Served once: remounting (a tab switch) doesn't steal the focus again.
      other.focus();
      render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
      await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(document.activeElement).toBe(other);
    } finally {
      other.remove();
    }
  });

  it('without a chat column around it (Mission Control), the card is the drop zone: files attach (de-duped); a non-file drag shows none', async () => {
    const path = '/Users/alex/Projects/harbor/src/notes.md';
    vi.spyOn(api, 'pathForFile').mockReturnValue(path);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    const card = textarea().parentElement!;   // the surface card carries the drag handlers; the textarea is its direct child

    // A non-file drag (a text selection) is not hijacked: no drop-zone overlay appears.
    fireEvent.dragEnter(card, { dataTransfer: { types: ['text/plain'], files: [] } });
    expect(screen.queryByTestId('composer-dropzone')).toBeNull();

    // A file drag shows the drop zone…
    const file = new File(['x'], 'notes.md');
    const fileDrag = { types: ['Files'], files: [file], dropEffect: 'none' };
    fireEvent.dragEnter(card, { dataTransfer: fileDrag });
    expect(screen.getByTestId('composer-dropzone').textContent).toContain('Drop 1 file to attach');   // the count, when the drag says

    // …and dropping attaches the file as a chip carrying the absolute dropped path.
    fireEvent.drop(card, { dataTransfer: fileDrag });
    const chip = await screen.findByTestId('composer-chip');
    expect(chip.textContent).toBe('notes.md');
    expect(chip.getAttribute('title')).toBe(path);
    expect(screen.queryByTestId('composer-dropzone')).toBeNull();   // the overlay clears on drop

    // A second drop of the same path does not double-add (addAttachment de-dupes by path).
    fireEvent.drop(card, { dataTransfer: fileDrag });
    await act(async () => {});
    expect(screen.getAllByTestId('composer-chip')).toHaveLength(1);
  });

  it('a dropped image gets the image chip, like a picked one; a dropped file with no path on disk is saved, then attached', async () => {
    const shot = new File(['png'], 'shot.png', { type: 'image/png' });
    const notes = new File(['x'], 'notes.md');
    const clip = new File(['y'], 'clip.txt');   // not backed by a file on disk: pathForFile answers '', so saveAttachment writes it
    const paths = new Map([[shot, '/Users/alex/Desktop/shot.png'], [notes, '/Users/alex/Projects/harbor/notes.md']]);
    vi.spyOn(api, 'pathForFile').mockImplementation((f) => paths.get(f) ?? '');
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    fireEvent.drop(textarea().parentElement!, { dataTransfer: { types: ['Files'], files: [shot, notes, clip], dropEffect: 'none' } });
    await waitFor(() => expect(screen.getAllByTestId('composer-chip')).toHaveLength(3));
    const chips = screen.getAllByTestId('composer-chip');
    expect(chips.map((c) => [c.getAttribute('title'), c.getAttribute('data-kind')])).toEqual([
      ['/Users/alex/Desktop/shot.png', 'image'],
      ['/Users/alex/Projects/harbor/notes.md', 'file'],
      [expect.stringMatching(new RegExp(`^/Users/alex/\\.muxcode/attachments/${CONV}/[0-9a-f]{16}-clip\\.txt$`)), 'file'],
    ]);
  });

  it('keeps the draft in the store across remounts and restores nothing on a failed send', async () => {
    vi.spyOn(api.conversations, 'send').mockRejectedValue(new Error("claude-work isn't available for new requests"));
    const first = render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    type('Keep me');
    first.unmount();
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    expect(textarea().value).toBe('Keep me');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(textarea().value).toBe('Keep me');
    expect(useSessionStore.getState().sending[CONV]).toBe(false);
  });
});

describe('message queue (§5.8)', () => {
  const liveWith = (queuedMessages?: QueuedMessage[]): LiveSessionState => ({
    conversationId: CONV, phase: 'running', mode: 'chat', accountId: ACCOUNTS.work.id, permissionMode: 'default', pendingPermissions: [],
    ...(queuedMessages ? { queuedMessages } : {}),
  });
  const seed = (live: LiveSessionState) => useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live } } });
  const QUEUED: QueuedMessage[] = [{ id: 'q1', text: 'Also update the README', ts: 1 }, { id: 'q2', text: 'Run the tests', ts: 2 }];

  it('while a turn runs: Stop, then Queue (unavailable until something is typed); ↵ queues, ⌘↵ and ⌃↵ send now', async () => {
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    expect(screen.getByRole('button', { name: 'Queue message' }).getAttribute('aria-disabled')).toBe('true');
    expect(textarea().placeholder).toContain('↵ queues a message, ⌘↵ sends now');
    type('Also update the README');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Queue message' }).getAttribute('aria-disabled')).toBeNull();
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(send).toHaveBeenLastCalledWith(CONV, 'Also update the README');   // main queues it behind the running turn
    expect(textarea().value).toBe('');

    type('Stop, fix the build first');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter', metaKey: true });
    });
    expect(send).toHaveBeenLastCalledWith(CONV, 'Stop, fix the build first', { interrupt: true });
    type('And the docs');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true });   // the terminal's send now, the same here
    });
    expect(send).toHaveBeenLastCalledWith(CONV, 'And the docs', { interrupt: true });
  });

  it('⌘↵ on a slash command queues it like ↵ (the CLI never sends one now)', async () => {
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    type('/compact keep the berth notes');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter', metaKey: true });
    });
    expect(send).toHaveBeenLastCalledWith(CONV, '/compact keep the berth notes');
  });

  it('Stop sits left of the send button, which never unmounts: not while a send is in flight, not when the turn starts', async () => {
    let release: () => void = () => {};
    const send = vi.spyOn(api.conversations, 'send').mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const { rerender } = render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    const sendButton = screen.getByTestId('composer-send');
    type('Check the berths');
    await act(async () => {
      fireEvent.click(sendButton);
    });
    expect(send).toHaveBeenCalledTimes(1);
    // In flight, and the turn has started: the same button, still the last one, a spinner in it; Stop appears to its left.
    rerender(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    expect(screen.getByTestId('composer-send')).toBe(sendButton);
    const stop = screen.getByRole('button', { name: 'Stop' });
    expect(stop.compareDocumentPosition(sendButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // A second click where the button was lands on the button again — never on Stop — and sends nothing more.
    fireEvent.click(screen.getByTestId('composer-send'));
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => release());
    expect(screen.getByTestId('composer-send')).toBe(sendButton);
    expect(screen.getByRole('button', { name: 'Queue message' })).toBe(sendButton);
  });

  it("Stop says it stops the turn and not the background agents", async () => {
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    fireEvent.focus(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Stop this turn — background agents keep running')).toBeTruthy();
  });

  it('lists queued messages; Edit puts one back into the draft, Send now sends it with interrupt, Remove drops it', async () => {
    const dequeue = vi.spyOn(api.conversations, 'dequeue').mockImplementation(async (_id, messageId) => QUEUED.filter((m) => m.id === messageId).map((m) => m.text));
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    seed(liveWith(QUEUED));
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    const rows = screen.getAllByTestId('queued-message');
    expect(rows.map((r) => r.textContent)).toEqual(['QueuedAlso update the README', 'QueuedRun the tests']);

    await act(async () => {
      fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Edit queued message' }));
    });
    expect(dequeue).toHaveBeenLastCalledWith(CONV, 'q1');
    expect(textarea().value).toBe('Also update the README');

    await act(async () => {
      fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Send now' }));
    });
    expect(dequeue).toHaveBeenLastCalledWith(CONV, 'q2');
    expect(send).toHaveBeenCalledWith(CONV, 'Run the tests', { interrupt: true });

    await act(async () => {
      fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Remove from queue' }));
    });
    expect(dequeue).toHaveBeenLastCalledWith(CONV, 'q1');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('Stop brings the queued messages back into the draft (before what is typed) and only then interrupts', async () => {
    const dequeue = vi.spyOn(api.conversations, 'dequeue').mockResolvedValue(QUEUED.map((m) => m.text));
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    seed(liveWith(QUEUED));
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    type('half typed');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    expect(dequeue).toHaveBeenCalledWith(CONV);
    expect(interrupt).toHaveBeenCalledWith(CONV);
    expect(dequeue.mock.invocationCallOrder[0]!).toBeLessThan(interrupt.mock.invocationCallOrder[0]!);
    expect(textarea().value).toBe('Also update the README\n\nRun the tests\n\nhalf typed');
  });

  it('↑ on an empty composer takes every queued message back for editing; no queue, no Send now when nothing runs', async () => {
    const dequeue = vi.spyOn(api.conversations, 'dequeue').mockResolvedValue(QUEUED.map((m) => m.text));
    seed(liveWith(QUEUED));
    const { rerender } = render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'ArrowUp' });
    });
    expect(dequeue).toHaveBeenCalledWith(CONV, undefined);
    expect(textarea().value).toBe('Also update the README\n\nRun the tests');

    rerender(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    expect(screen.queryByRole('button', { name: 'Send now' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Remove from queue' })).toHaveLength(2);
  });

  it('a queued slash command has no Send now: it waits for the turn like ↵', () => {
    seed(liveWith([{ id: 'q1', text: '/compact', ts: 1 }, { id: 'q2', text: 'Run the tests', ts: 2 }]));
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    const rows = screen.getAllByTestId('queued-message');
    expect(within(rows[0]!).queryByRole('button', { name: 'Send now' })).toBeNull();
    expect(within(rows[1]!).getByRole('button', { name: 'Send now' })).toBeTruthy();
  });
});

describe('"/" command menu', () => {
  const LIST: SlashCommandInfo[] = [
    { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional custom summarization instructions>' },
    { name: 'context', description: 'Visualize current context usage as a colored grid' },
    { name: 'clear', description: 'Clear conversation history and free up context', aliases: ['reset', 'new'] },
    { name: 'usage', description: 'Show plan usage limits', aliases: ['cost', 'stats'] },
    { name: 'berth-report', description: 'Summarise berth availability for a week (project)', argumentHint: '<week>' },
  ];
  const menu = () => screen.queryByRole('listbox', { name: 'Commands' });
  const options = () => within(menu()!).getAllByRole('option').map((o) => o.textContent);
  const enter = async (extra: Record<string, unknown> = {}) => {
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter', ...extra });
    });
  };

  it('"/" lists the session\'s commands with their hints; ↵ completes a name being typed, ↑↓ move, esc closes without interrupting', async () => {
    const list = vi.spyOn(api.conversations, 'slashCommands').mockResolvedValue(LIST);
    const interrupt = vi.spyOn(api.conversations, 'interrupt').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    type('/');
    await screen.findByRole('listbox', { name: 'Commands' });
    expect(list).toHaveBeenCalledWith(CONV);
    expect(options()).toEqual([
      '/berth-report<week>Summarise berth availability for a week (project)',
      '/clearClear conversation history and free up context',
      '/compact<optional custom summarization instructions>Clear conversation history but keep a summary in context',
      '/contextVisualize current context usage as a colored grid',
      '/usageShow plan usage limits',
    ]);

    type('/co');
    // compact, context, usage through its alias "cost", then clear — only because its description has "co" in it.
    await waitFor(() => expect(options()).toHaveLength(4));
    await enter();
    expect(textarea().value).toBe('/compact ');                // ↵ completes the highlighted name
    await waitFor(() => expect(menu()).toBeNull());

    type('/co');
    await waitFor(() => expect(options()).toHaveLength(4));
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' });
    fireEvent.keyDown(textarea(), { key: 'Tab' });
    expect(textarea().value).toBe('/context ');

    type('/us');
    await screen.findByRole('listbox', { name: 'Commands' });
    fireEvent.keyDown(textarea(), { key: 'Escape' });
    await waitFor(() => expect(menu()).toBeNull());
    fireEvent.select(textarea());                               // moving the caret doesn't bring a dismissed menu back…
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(menu()).toBeNull();
    expect(interrupt).not.toHaveBeenCalled();
    type('/usa');                                               // …typing does
    await screen.findByRole('listbox', { name: 'Commands' });
  });

  it('esc never opens the menu: on a "/" draft the first key after the focus comes back fires onSelect too, and for esc it is ignored', async () => {
    // Journey 19 once saw the menu open after esc: the focus had left the composer (the blur closes the menu), and esc came with the
    // focus back — React fires onSelect for that first key after onKeyDown, which found the "/" draft and opened the menu again.
    vi.spyOn(api.conversations, 'slashCommands').mockResolvedValue(LIST);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    act(() => textarea().focus());
    type('/');
    await screen.findByRole('listbox', { name: 'Commands' });
    act(() => textarea().blur());
    await waitFor(() => expect(menu()).toBeNull());
    act(() => textarea().focus());
    fireEvent.keyDown(textarea(), { key: 'Escape' });
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(menu()).toBeNull();
    // Any other first key after a focus still shows the command under the caret, as before.
    act(() => textarea().blur());
    act(() => textarea().focus());
    fireEvent.keyDown(textarea(), { key: 'ArrowRight' });
    await screen.findByRole('listbox', { name: 'Commands' });
  });

  it('↵ on a fully typed name sends it; /model, /effort and /clear run through MuxCode', async () => {
    vi.spyOn(api.conversations, 'slashCommands').mockResolvedValue(LIST);
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    const setModel = vi.spyOn(api.conversations, 'setModel').mockResolvedValue(undefined);
    const setEffort = vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);

    type('/context');
    await screen.findByRole('listbox', { name: 'Commands' });
    await enter();
    expect(send).toHaveBeenCalledWith(CONV, '/context');
    expect(textarea().value).toBe('');
    await waitFor(() => expect(menu()).toBeNull());

    type('/cost');                                              // an alias names the command too
    await screen.findByRole('listbox', { name: 'Commands' });
    await enter();
    expect(send).toHaveBeenLastCalledWith(CONV, '/cost');

    type('/model claude-opus-4-8');
    await enter();
    expect(setModel).toHaveBeenCalledWith(CONV, 'claude-opus-4-8');
    type('/effort max');
    await enter();
    expect(setEffort).toHaveBeenCalledWith(CONV, 'max');
    expect(textarea().value).toBe('');
    expect(send).toHaveBeenCalledTimes(2);                      // neither went to the CLI

    // /clear used to be refused with a notice. It runs now (§5.8d): MuxCode clears the context itself, so the record follows.
    const clearContext = vi.spyOn(api.conversations, 'clearContext').mockResolvedValue(undefined);
    type('/clear');
    await screen.findByRole('listbox', { name: 'Commands' });
    await enter();
    expect(clearContext).toHaveBeenCalledWith(CONV, undefined);
    expect(textarea().value).toBe('');                           // the draft empties, like the other MuxCode commands
    expect(send).toHaveBeenCalledTimes(2);                       // and it never reaches the CLI as text

    // Anything after the command is the next message: the clear must not cost the owner what they had already written (§5.8d).
    type('/clear now fix the header');
    await enter();
    expect(clearContext).toHaveBeenLastCalledWith(CONV, { message: 'now fix the header' });
    expect(send).toHaveBeenCalledTimes(2);                       // carried by the clear, not sent separately
    expect(textarea().value).toBe('');

    type('/week');
    await waitFor(() => expect(options()).toEqual([expect.stringContaining('/berth-report')]));
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' });        // arrowed to a description match: ↵ takes it
    await enter();
    expect(textarea().value).toBe('/berth-report ');
  });
});

describe('prompt history (↑ / ↓, §5.18)', () => {
  const CHIP = { path: 'src/screens/CarerHome.tsx', kind: 'file' as const };
  const ENTRIES: PromptHistoryEntry[] = [   // this session's first, newest first (prompts.history)
    { text: 'Run the snapshot tests', projectId: 'proj-harbor', conversationId: CONV, at: 3 },
    { text: 'Fix the header spacing', attachments: [CHIP], projectId: 'proj-harbor', conversationId: CONV, at: 2 },
    { text: '/compact', projectId: 'proj-harbor', conversationId: 'conv-other', at: 4 },
  ];
  const key = async (k: string, extra: Record<string, unknown> = {}) => {
    let notPrevented = true;
    await act(async () => {
      notPrevented = fireEvent.keyDown(textarea(), { key: k, ...extra });
      await new Promise((r) => setTimeout(r, 0));   // the caret is placed in the next frame
    });
    return notPrevented;
  };
  const label = () => screen.queryByTestId('history-position')?.textContent;
  const chips = () => screen.queryAllByTestId('composer-chip').map((c) => c.getAttribute('title'));
  /** prompts.* as main answers them: a recorded message is the next history's newest. */
  const renderWithHistory = async () => {
    let entries = [...ENTRIES];
    const history = vi.spyOn(api.prompts, 'history').mockImplementation(async () => entries);
    const record = vi.spyOn(api.prompts, 'record').mockImplementation(async (conversationId, e) => {
      entries = [{ ...e, projectId: 'proj-harbor', conversationId, at: 9 }, ...entries];
    });
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    await act(async () => {});
    return { history, record };
  };

  it('↑ recalls the messages sent before, newest first, with their chips and the caret at the end; ↓ comes back to the draft', async () => {
    await renderWithHistory();
    type('half typed');
    expect(await key('ArrowUp')).toBe(false);
    expect(textarea().value).toBe('Run the snapshot tests');
    expect(textarea().selectionStart).toBe('Run the snapshot tests'.length);
    expect(label()).toBe('History 3/3');

    await key('ArrowUp');
    expect(textarea().value).toBe('Fix the header spacing');
    expect(chips()).toEqual([CHIP.path]);
    expect(label()).toBe('History 2/3');
    await key('ArrowUp');
    expect(textarea().value).toBe('/compact');                  // another session's message; the "/" menu stays closed
    expect(screen.queryByRole('listbox', { name: 'Commands' })).toBeNull();
    expect(await key('ArrowUp')).toBe(false);                   // the oldest: stays
    expect(textarea().value).toBe('/compact');

    await key('ArrowDown');
    expect(textarea().value).toBe('Fix the header spacing');
    expect(textarea().selectionStart).toBe(0);
    await key('ArrowDown');
    await key('ArrowDown');
    expect(textarea().value).toBe('half typed');
    expect(chips()).toEqual([]);
    expect(label()).toBeUndefined();
    expect(await key('ArrowDown')).toBe(true);                  // not browsing: the caret's key again
  });

  it('only on the first / last line: ↑ inside a multi-line draft moves the caret; edits to a recalled message are kept while browsing', async () => {
    await renderWithHistory();
    type('first line\nsecond line');
    expect(await key('ArrowUp')).toBe(true);                    // caret on the second line
    expect(textarea().value).toBe('first line\nsecond line');
    textarea().setSelectionRange(3, 3);
    await key('ArrowUp');
    expect(textarea().value).toBe('Run the snapshot tests');

    type('Run the snapshot tests again');                       // edited: no label
    expect(label()).toBeUndefined();
    await key('ArrowUp');
    expect(textarea().value).toBe('Fix the header spacing');
    await key('ArrowDown');
    expect(textarea().value).toBe('Run the snapshot tests again');
    await key('ArrowDown');
    expect(textarea().value).toBe('first line\nsecond line');
  });

  it('⌃P / ⌃N work like ↑ / ↓; a message sent is recorded with its chips and is the next ↑', async () => {
    const { record } = await renderWithHistory();
    vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    await key('p', { ctrlKey: true });
    await key('p', { ctrlKey: true });
    expect(textarea().value).toBe('Fix the header spacing');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(api.conversations.send).toHaveBeenCalledWith(CONV, 'Fix the header spacing\n\n@src/screens/CarerHome.tsx');
    expect(record).toHaveBeenCalledWith(CONV, { text: 'Fix the header spacing', attachments: [CHIP] });

    type('Ship it');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(record).toHaveBeenLastCalledWith(CONV, { text: 'Ship it' });
    await key('ArrowUp');
    expect(textarea().value).toBe('Ship it');
    await key('n', { ctrlKey: true });
    expect(textarea().value).toBe('');
  });

  it('a MuxCode command is recorded too; a refused one is not; a menu keeps the arrows; queued messages come before history', async () => {
    const { record } = await renderWithHistory();
    vi.spyOn(api.conversations, 'setEffort').mockResolvedValue(undefined);
    vi.spyOn(api.conversations, 'slashCommands').mockResolvedValue([{ name: 'compact' }, { name: 'context' }]);
    type('/effort max');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(record).toHaveBeenCalledWith(CONV, { text: '/effort max' });
    // /clear is recorded like any other MuxCode command now that it runs; only a REFUSED command is left out of ↑ history.
    vi.spyOn(api.conversations, 'clearContext').mockResolvedValue(undefined);
    type('/clear');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(record).toHaveBeenCalledTimes(2);
    type('/exit');
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(record).toHaveBeenCalledTimes(2);                     // refused: not recorded

    type('/co');
    await screen.findByRole('listbox', { name: 'Commands' });
    await key('ArrowUp');
    expect(textarea().value).toBe('/co');                        // the menu's highlight moved instead
    cleanup();

    const dequeue = vi.spyOn(api.conversations, 'dequeue').mockResolvedValue(['Also update the README']);
    useSessionStore.setState({ sessions: { [CONV]: { status: 'ready', items: [], index: {}, live: {
      conversationId: CONV, phase: 'running', mode: 'chat', accountId: ACCOUNTS.work.id, permissionMode: 'default', pendingPermissions: [],
      queuedMessages: [{ id: 'q1', text: 'Also update the README', ts: 1 }],
    } } }, drafts: {} });
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} running />);
    await act(async () => {});
    await key('ArrowUp');
    expect(dequeue).toHaveBeenCalledWith(CONV, undefined);
    expect(textarea().value).toBe('Also update the README');
  });
});
