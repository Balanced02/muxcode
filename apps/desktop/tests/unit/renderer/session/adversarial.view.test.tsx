// @vitest-environment jsdom
// Adversarial review of the session view: permission card races (double click, key auto-repeat, withdrawn and stale requests,
// other conversations), composer mention keyboard navigation and search races, blocked composer states, Files tab errors,
// transcript windowing / stick-to-bottom, markdown safety and huge Bash output. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { FileEntry, LiveSessionState, PermissionRequest } from '@shared/models';
import { Composer } from '../../../../src/renderer/src/components/session/Composer';
import { FilesTab } from '../../../../src/renderer/src/components/session/files/FilesTab';
import { PermissionPrompt } from '../../../../src/renderer/src/components/session/PermissionPrompt';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { BashOutputCard, OUTPUT_COLLAPSED_CHARS, OUTPUT_MAX_CHARS } from '../../../../src/renderer/src/components/session/chat/ToolBlocks';
import { TRANSCRIPT_WINDOW, Transcript } from '../../../../src/renderer/src/components/session/chat/Transcript';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { ensureSessionEvents, useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { ACCOUNTS, HARBOR, installDomShims, resetSessionStore, seedAccounts, text, tool, user } from './fixtures';

beforeAll(installDomShims);
beforeEach(() => {
  resetSessionStore();
  seedAccounts();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useUiStore.getState().closeAllOverlays();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
}

const withContext = (ui: React.ReactElement) => (
  <SessionChatProvider value={{ conversationId: 'conv-1', cwd: HARBOR, userInitial: 'A', focusBanner: () => true }}>{ui}</SessionChatProvider>
);

// ---- permission card ----------------------------------------------------------------------------------------------------

describe('PermissionPrompt races', () => {
  const bash: PermissionRequest = { requestId: 'perm-a', toolName: 'Bash', toolUseId: 'toolu_a', input: { command: 'npm test' } };
  const edit: PermissionRequest = {
    requestId: 'perm-b', toolName: 'Edit', toolUseId: 'toolu_b',
    input: { file_path: `${HARBOR}/src/a.ts`, old_string: 'a', new_string: 'b' },
  };
  const liveOf = (conversationId: string, pendingPermissions: PermissionRequest[]): LiveSessionState => ({
    conversationId, phase: 'requires_action', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions,
  });

  function mount(requests: PermissionRequest[], respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined)) {
    ensureSessionEvents();
    useSessionStore.setState({ sessions: { 'conv-1': { status: 'ready', items: [], index: {}, live: liveOf('conv-1', requests) } } });
    function Harness() {
      const pending = useSessionStore((s) => s.sessions['conv-1']?.live?.pendingPermissions ?? []);
      return pending.length > 0 ? withContext(<PermissionPrompt conversationId="conv-1" requests={pending} />) : null;
    }
    render(<Harness />);
    return respond;
  }

  it('a double click on Allow answers once, even when the queue moves on between the clicks', async () => {
    const call = deferred<void>();
    const respond = mount([bash, edit], vi.spyOn(api.conversations, 'respondPermission').mockReturnValue(call.promise));
    const allow = screen.getByRole('button', { name: /^Allow/ });
    await act(async () => {
      fireEvent.click(allow);
      fireEvent.click(allow);
      fireEvent.click(screen.getByRole('button', { name: /^Allow/ }));
    });
    expect(respond).toHaveBeenCalledOnce();
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-a', { behavior: 'allow' });
    call.resolve();
    await act(async () => {});
    expect(screen.getByText('Allow Claude to use Edit?')).toBeTruthy();
  });

  it('a held ↵ (auto-repeat) does not answer the next request in the queue', async () => {
    const respond = mount([bash, edit]);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', repeat: true });
      fireEvent.keyDown(window, { key: 'Enter', repeat: true });
    });
    expect(respond).toHaveBeenCalledOnce();
    expect(screen.getByText('Allow Claude to use Edit?')).toBeTruthy();
  });

  it('disappears when the CLI withdraws the request, and a stale state never brings an answered one back', async () => {
    const call = deferred<void>();
    const respond = mount([bash], vi.spyOn(api.conversations, 'respondPermission').mockReturnValue(call.promise));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });
    expect(screen.queryByTestId('permission-prompt')).toBeNull();
    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: liveOf('conv-1', [bash]) });   // emitted before main handled the answer
    });
    expect(screen.queryByTestId('permission-prompt')).toBeNull();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).toHaveBeenCalledOnce();
    call.resolve();

    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: liveOf('conv-1', [edit]) });
    });
    expect(screen.getByTestId('permission-prompt')).toBeTruthy();
    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: { ...liveOf('conv-1', []), phase: 'running' } });   // control_cancel_request
    });
    expect(screen.queryByTestId('permission-prompt')).toBeNull();
  });

  it('↵ on a focused Deny button denies (native click) without also allowing', async () => {
    const respond = mount([bash]);
    const deny = screen.getByRole('button', { name: /^Deny/ });
    deny.focus();
    await act(async () => {
      fireEvent.keyDown(deny, { key: 'Enter' });
      fireEvent.click(deny);
    });
    expect(respond).toHaveBeenCalledOnce();
    expect(respond.mock.calls[0]![2]).toMatchObject({ behavior: 'deny' });
  });

  it('↵ while renaming the session (a non-empty field) and inside an open menu is left alone', async () => {
    const respond = mount([bash]);
    const input = document.createElement('input');
    input.value = 'Carer home header fix';
    document.body.appendChild(input);
    const menu = document.createElement('div');
    menu.setAttribute('data-radix-popper-content-wrapper', '');
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      document.body.appendChild(menu);
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    menu.remove();
    input.remove();
    expect(respond).not.toHaveBeenCalled();
  });

  it('caps a huge command preview', () => {
    const command = `cat <<'EOF' > big.txt\n${'x'.repeat(50_000)}\nEOF`;
    mount([{ ...bash, input: { command } }]);
    const pre = screen.getByTestId('permission-prompt').querySelector('pre')!;
    expect(pre.textContent!.length).toBeLessThan(4_100);
  });
});

// ---- composer -------------------------------------------------------------------------------------------------------------

describe('Composer mentions: keyboard and races', () => {
  const CONV = 'conv-composer';
  const files = (...paths: string[]): FileEntry[] => paths.map((p) => ({ path: p, name: p.split('/').at(-1)!, type: 'file' }));
  const textarea = () => screen.getByRole('textbox', { name: 'Message Claude' }) as HTMLTextAreaElement;
  const type = (value: string) => {
    const el = textarea();
    fireEvent.change(el, { target: { value, selectionStart: value.length } });
    el.setSelectionRange(value.length, value.length);
  };

  it('↓ / ↑ move the highlight with wrap-around, hover moves it too, and ↵ picks the highlighted file', async () => {
    vi.spyOn(api.files, 'search').mockResolvedValue(files('src/screens/CarerHome.tsx', 'src/screens/ShiftDetail.tsx', 'src/components/ShiftCard.tsx'));
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    type('@s');
    await screen.findAllByRole('option');
    const selected = () => screen.getAllByRole('option').findIndex((o) => o.getAttribute('aria-selected') === 'true');
    expect(selected()).toBe(0);
    fireEvent.keyDown(textarea(), { key: 'ArrowUp' });
    expect(selected()).toBe(2);
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' });
    expect(selected()).toBe(0);
    fireEvent.keyDown(textarea(), { key: 'ArrowDown' });
    expect(selected()).toBe(1);
    fireEvent.mouseEnter(screen.getAllByRole('option')[2]!);
    expect(selected()).toBe(2);
    fireEvent.keyDown(textarea(), { key: 'ArrowUp' });
    fireEvent.keyDown(textarea(), { key: 'Enter' });
    expect((await screen.findByTestId('composer-chip')).getAttribute('title')).toBe('src/screens/ShiftDetail.tsx');
    expect(send).not.toHaveBeenCalled();
  });

  it('drops a slow answer for an older query, and ↵ while the list is still loading does not send', async () => {
    const slow = deferred<FileEntry[]>();
    const fast = deferred<FileEntry[]>();
    const search = vi.spyOn(api.files, 'search').mockImplementation((_cwd, q) => (q === 'car' ? slow.promise : fast.promise));
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    type('@car');
    await waitFor(() => expect(search).toHaveBeenCalledWith(HARBOR, 'car', 8));
    type('@shift');
    await waitFor(() => expect(search).toHaveBeenCalledWith(HARBOR, 'shift', 8));
    await act(async () => {
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(send).not.toHaveBeenCalled();
    await act(async () => fast.resolve(files('src/components/ShiftCard.tsx')));
    await act(async () => slow.resolve(files('src/screens/CarerHome.tsx')));
    const options = screen.getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['ShiftCard.tsxsrc/components']);
  });

  it('the @ button keeps the file list open after the textarea blurs and focus comes back', async () => {
    vi.spyOn(api.files, 'list').mockResolvedValue(files('README.md', 'package.json'));
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />);
    const el = textarea();
    el.focus();
    type('Look at');
    const button = screen.getByRole('button', { name: 'Mention a file' });
    await act(async () => {
      button.focus();   // pressing the button moves focus off the textarea (blur)
      fireEvent.click(button);
    });
    await screen.findAllByRole('option');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 220));   // past the blur close delay
    });
    expect(document.activeElement).toBe(textarea());
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('never sends while the session is switching accounts, even with a draft', async () => {
    const send = vi.spyOn(api.conversations, 'send').mockResolvedValue(undefined);
    useSessionStore.getState().setDraft(CONV, 'Keep going');
    render(<Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} disabledReason="Switching account…" busy />);
    expect(textarea().disabled).toBe(true);
    const sendButton = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(sendButton.disabled).toBe(true);
    await act(async () => {
      fireEvent.click(sendButton);
      fireEvent.keyDown(textarea(), { key: 'Enter' });
    });
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Mention a file' })).toHaveProperty('disabled', true);
  });
});

// ---- files tab ------------------------------------------------------------------------------------------------------------

describe('FilesTab errors', () => {
  it('shows an open error (path outside the project) with Try again, and a folder that fails to list', async () => {
    useEditorStore.setState({ byCwd: {}, closeAsk: undefined });
    const entries: FileEntry[] = [
      { path: 'linked', name: 'linked', type: 'dir' },
      { path: 'secrets.txt', name: 'secrets.txt', type: 'file', size: 10 },
    ];
    vi.spyOn(api.files, 'list').mockImplementation((_cwd, dir) => (dir ? Promise.reject(new Error('Path resolves outside the project')) : Promise.resolve(entries)));
    const read = vi.spyOn(api.files, 'open').mockRejectedValue(new Error('Path resolves outside the project'));
    render(<FilesTab cwd={HARBOR} />);
    fireEvent.click(await screen.findByRole('treeitem', { name: /secrets\.txt/ }));
    expect(await screen.findByText("Couldn't open the file")).toBeTruthy();
    expect(screen.getByText('Path resolves outside the project')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByRole('treeitem', { name: /linked/ }));
    const row = await screen.findByTestId('files-dir-error');
    expect(row.textContent).toContain('Path resolves outside the project');
    expect(within(row).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

// ---- transcript -----------------------------------------------------------------------------------------------------------

describe('Transcript scrolling', () => {
  /** jsdom has no layout: give the scroll box a height that follows the rendered blocks. */
  function fakeLayout(scroller: HTMLElement) {
    let top = 0;
    const content = scroller.firstElementChild as HTMLElement;
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => content.children.length * 100 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = Math.max(0, Math.min(v, content.children.length * 100 - 500))) });
    (scroller as { scrollTo?: unknown }).scrollTo = ({ top: t }: { top: number }) => {
      scroller.scrollTop = t;
    };
  }
  const users = (n: number, from = 0): ChatItem[] => Array.from({ length: n }, (_, i) => user(`m${from + i}`, `Message ${from + i}`));

  it('loading earlier blocks keeps the reader on the same message', async () => {
    const items = users(150);
    render(withContext(<Transcript items={items} />));
    const scroller = screen.getByTestId('transcript-scroll');
    fakeLayout(scroller);
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    const before = scroller.scrollHeight;
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Show 60 earlier messages/ })));
    expect(screen.getByText('Message 30')).toBeTruthy();
    expect(scroller.scrollHeight - before).toBe(TRANSCRIPT_WINDOW * 100);
    expect(scroller.scrollTop).toBe(TRANSCRIPT_WINDOW * 100);
  });

  it('sticks to the bottom while streaming, stays put when scrolled up, and Jump to latest returns', async () => {
    const items = users(20);
    const { rerender } = render(withContext(<Transcript items={items} running />));
    const scroller = screen.getByTestId('transcript-scroll');
    fakeLayout(scroller);
    let next = [...items, text('a1', 'Str', { streaming: true })];
    rerender(withContext(<Transcript items={next} running />));
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - 500);

    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(screen.getByRole('button', { name: /Jump to latest/ })).toBeTruthy();
    next = [...items, text('a1', 'Streaming more', { streaming: true }), ...users(3, 100)];
    rerender(withContext(<Transcript items={next} running />));
    expect(scroller.scrollTop).toBe(0);

    fireEvent.click(screen.getByRole('button', { name: /Jump to latest/ }));
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - 500);
    expect(screen.queryByRole('button', { name: /Jump to latest/ })).toBeNull();
  });

  it('a reset to a shorter list re-windows without crashing or losing the newest blocks', () => {
    const { rerender } = render(withContext(<Transcript items={users(200)} />));
    rerender(withContext(<Transcript items={users(5, 500)} />));
    expect(screen.getByText('Message 504')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /earlier/ })).toBeNull();
  });
});

describe('markdown safety in the transcript', () => {
  it('renders no raw HTML, keeps javascript: links inert and opens web links through app.openExternal', () => {
    const open = vi.spyOn(api.app, 'openExternal').mockResolvedValue(undefined);
    const body = [
      'Hello <img src=x onerror="window.__pwned=1"> <script>window.__pwned=2</script>',
      '<a href="https://evil.example.com">raw anchor</a>',
      '[click](javascript:alert(1)) and [file](file:///etc/hosts) and [docs](https://docs.example.com/guide)',
    ].join('\n\n');
    const { container } = render(withContext(<Transcript items={[text('a1', body)]} />));
    expect(container.querySelector('img, script, iframe')).toBeNull();
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
    const anchors = [...container.querySelectorAll('a')];
    expect(anchors.map((a) => a.getAttribute('href'))).toEqual(['https://docs.example.com/guide']);
    expect(screen.getByText('click').closest('a')).toBeNull();
    fireEvent.click(anchors[0]!);
    expect(open).toHaveBeenCalledWith('https://docs.example.com/guide');
  });
});

describe('huge Bash output', () => {
  it('caps the collapsed and expanded output, strips ANSI, and copies everything', async () => {
    const copy = vi.spyOn(api.app, 'copyText').mockResolvedValue(undefined);
    const line = `\x1b[32m${'y'.repeat(300_000)}\x1b[0m`;
    const t = tool('b1', 'Bash', { command: 'cat bundle.min.js' }, 'done', { result: { text: line, isError: false, truncated: true } });
    render(withContext(<BashOutputCard tool={t} />));
    const card = screen.getByTestId('bash-output');
    const pre = () => card.querySelector('pre')!;
    expect(pre().textContent!.length).toBeLessThanOrEqual(OUTPUT_COLLAPSED_CHARS);
    expect(pre().textContent).not.toContain('\x1b');
    fireEvent.click(within(card).getByRole('button', { name: /Show all/ }));
    expect(pre().textContent!.length).toBeLessThanOrEqual(OUTPUT_MAX_CHARS);
    expect(within(card).getByRole('note').textContent).toContain('Copy output copies all of it');
    fireEvent.click(within(card).getByRole('button', { name: 'Copy output' }));
    expect(copy).toHaveBeenCalledWith('y'.repeat(300_000));
  });
});
