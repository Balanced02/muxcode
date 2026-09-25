// @vitest-environment jsdom
// ChatSurface (DESIGN §4 Composer "Drag-to-upload", "Type to focus"): the session's whole chat column is ONE drop zone for files — the
// composer inside keeps none of its own — with an overlay that never sticks; files with no path on disk are saved through
// conversations.saveAttachment; and a printable key typed while the composer is not focused goes to it.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ATTACHMENT_BYTES } from '@shared/attachments';
import { ChatSurface } from '../../../../src/renderer/src/components/session/ChatSurface';
import { Composer } from '../../../../src/renderer/src/components/session/Composer';
import { LEAVE_MS, WATCHDOG_MS } from '../../../../src/renderer/src/components/session/useFileDrop';
import { api } from '../../../../src/renderer/src/lib/api';
import { INTERNAL_DRAG_TYPE } from '../../../../src/renderer/src/lib/fileDrop';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { ACCOUNTS, HARBOR, installDomShims, resetSessionStore } from './fixtures';

beforeAll(installDomShims);
beforeEach(() => {
  resetSessionStore();
  useAppStore.setState({ notices: [] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

const CONV = 'conv-carer-home';
const textarea = () => screen.getByRole('textbox', { name: 'Message Claude' }) as HTMLTextAreaElement;
const overlay = () => screen.queryByTestId('chat-dropzone');
const transcript = () => screen.getByTestId('transcript-scroll');

function renderChat(o: { enabled?: boolean; disabledReason?: string } = {}) {
  return render(
    <>
      <ChatSurface enabled={o.enabled ?? true} className="flex flex-col" data-testid="session-view">
        <div data-testid="transcript-scroll" tabIndex={-1}>
          <p data-testid="turn">Earlier turn</p>
        </div>
        <Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} disabledReason={o.disabledReason} />
      </ChatSurface>
      <aside data-testid="right-panel"><textarea aria-label="Commit message" /></aside>
    </>,
  );
}

const fileDrag = (files: File[], extra: string[] = []) => ({ types: ['Files', ...extra], files, items: files.map(() => ({ kind: 'file' })), dropEffect: 'none' });

describe('ChatSurface: the chat column is the drop zone', () => {
  it('a file drag anywhere on the column shows ONE overlay with the count; the composer card shows none of its own', () => {
    renderChat();
    fireEvent.dragEnter(screen.getByTestId('turn'), { dataTransfer: fileDrag([new File(['a'], 'a.png'), new File(['b'], 'b.md')]) });
    expect(overlay()?.textContent).toContain('Drop 2 files to attach');
    expect(screen.queryByTestId('composer-dropzone')).toBeNull();
    // Moving onto the composer keeps the one overlay (the card is part of the zone, not a second zone).
    fireEvent.dragOver(textarea(), { dataTransfer: fileDrag([new File(['a'], 'a.png')]) });
    expect(screen.getAllByTestId('chat-dropzone')).toHaveLength(1);
    expect(screen.queryByTestId('composer-dropzone')).toBeNull();
  });

  it('a drop on the transcript adds every file as a chip — a pathless one saved into the attachments folder — and focuses the composer', async () => {
    const onDisk = new File(['x'], 'notes.md');
    const fromWeb = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'diagram.png', { type: 'image/png' });   // no path: saved
    vi.spyOn(api, 'pathForFile').mockImplementation((f) => (f === onDisk ? '/Users/alex/Projects/harbor/notes.md' : ''));
    const save = vi.spyOn(api.conversations, 'saveAttachment');
    renderChat();
    const drag = fileDrag([onDisk, fromWeb]);
    fireEvent.dragEnter(transcript(), { dataTransfer: drag });
    expect(overlay()).not.toBeNull();
    const drop = fireEvent.drop(transcript(), { dataTransfer: drag });
    expect(drop).toBe(false);                    // taken: prevented
    expect(overlay()).toBeNull();                // gone at once
    expect(document.activeElement).toBe(textarea());
    const chips = await screen.findAllByTestId('composer-chip');
    expect(chips.map((c) => [c.getAttribute('title'), c.getAttribute('data-kind')])).toEqual([
      ['/Users/alex/Projects/harbor/notes.md', 'file'],
      [expect.stringMatching(new RegExp(`^/Users/alex/\\.muxcode/attachments/${CONV}/[0-9a-f]{16}-diagram\\.png$`)), 'image'],
    ]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0]).toBe(CONV);
    expect(save.mock.calls[0]![1]).toMatchObject({ name: 'diagram.png', type: 'image/png' });
    expect(Array.from(save.mock.calls[0]![1].data)).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it('a file over 25 MB with no path is refused before it is sent, with a notice; the others still attach', async () => {
    const huge = new File(['x'], 'movie.mov', { type: 'video/quicktime' });
    Object.defineProperty(huge, 'size', { value: MAX_ATTACHMENT_BYTES + 1 });
    const small = new File(['y'], 'small.png', { type: 'image/png' });
    vi.spyOn(api, 'pathForFile').mockReturnValue('');
    const save = vi.spyOn(api.conversations, 'saveAttachment');
    renderChat();
    fireEvent.drop(transcript(), { dataTransfer: fileDrag([huge, small]) });
    const chips = await screen.findAllByTestId('composer-chip');
    // The chip shows the dropped name; its path (the tooltip) is the saved file, content-hash prefix and all.
    expect(chips.map((c) => c.textContent)).toEqual(['small.png']);
    expect(chips[0]!.getAttribute('title')).toMatch(/\/\.muxcode\/attachments\/[^/]+\/[0-9a-f]{16}-small\.png$/);
    expect(save).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().notices.at(-1)).toMatchObject({
      level: 'error', message: "Couldn't attach movie.mov", detail: '“movie.mov” is 25.0 MB. Attachments can be at most 25 MB.',
    });
  });

  it('a text selection dragged around is left alone: no overlay, and its drop is not taken', () => {
    renderChat();
    const text = { types: ['text/plain', 'text/html'], files: [], items: [{ kind: 'string' }] };
    fireEvent.dragEnter(transcript(), { dataTransfer: text });
    fireEvent.dragOver(transcript(), { dataTransfer: text });
    expect(overlay()).toBeNull();
    expect(fireEvent.drop(textarea(), { dataTransfer: text })).toBe(true);   // not prevented: the textarea inserts it
    expect(screen.queryByTestId('composer-chip')).toBeNull();
  });

  it('a drag that started inside the app (a transcript image) is not an upload', () => {
    const save = vi.spyOn(api.conversations, 'saveAttachment');
    renderChat();
    const internal = fileDrag([new File(['i'], 'shot.png', { type: 'image/png' })], ['text/uri-list', INTERNAL_DRAG_TYPE]);
    fireEvent.dragEnter(transcript(), { dataTransfer: internal });
    expect(overlay()).toBeNull();
    expect(fireEvent.drop(transcript(), { dataTransfer: internal })).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByTestId('composer-chip')).toBeNull();
  });

  it('a disabled composer (limited, switching…) shows no overlay and takes nothing', () => {
    const save = vi.spyOn(api.conversations, 'saveAttachment');
    vi.spyOn(api, 'pathForFile').mockReturnValue('/Users/alex/Desktop/a.png');
    renderChat({ disabledReason: "claude-work isn't available — switch account to continue" });
    const drag = fileDrag([new File(['a'], 'a.png')]);
    fireEvent.dragEnter(transcript(), { dataTransfer: drag });
    expect(overlay()).toBeNull();
    expect(screen.queryByTestId('composer-dropzone')).toBeNull();
    expect(fireEvent.drop(transcript(), { dataTransfer: drag })).toBe(true);
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByTestId('composer-chip')).toBeNull();
  });

  it('off (any tab but Chat): nothing', () => {
    renderChat({ enabled: false });
    fireEvent.dragEnter(transcript(), { dataTransfer: fileDrag([new File(['a'], 'a.png')]) });
    expect(overlay()).toBeNull();
  });

  it('the right panel is not part of it', () => {
    renderChat();
    fireEvent.dragEnter(screen.getByTestId('right-panel'), { dataTransfer: fileDrag([new File(['a'], 'a.png')]) });
    expect(overlay()).toBeNull();
  });

  it('a layer portalled out of the column (the transcript\'s image dialog, a popover) is not part of it, though React bubbles its events here', () => {
    const save = vi.spyOn(api.conversations, 'saveAttachment');
    vi.spyOn(api, 'pathForFile').mockReturnValue('/Users/alex/Desktop/a.png');
    render(
      <ChatSurface enabled className="flex flex-col" data-testid="session-view">
        <div data-testid="transcript-scroll" tabIndex={-1}>
          {createPortal(<div role="dialog" aria-label="Image" data-testid="portal-dialog"><p data-testid="portal-body">shot</p></div>, document.body)}
        </div>
        <Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />
      </ChatSurface>,
    );
    const drag = fileDrag([new File(['a'], 'a.png')]);
    fireEvent.dragEnter(screen.getByTestId('portal-body'), { dataTransfer: drag });
    fireEvent.dragOver(screen.getByTestId('portal-body'), { dataTransfer: drag });
    expect(overlay()).toBeNull();
    expect(fireEvent.drop(screen.getByTestId('portal-body'), { dataTransfer: drag })).toBe(true);   // not taken: dropGuard cancels it
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByTestId('composer-chip')).toBeNull();
    // The column itself still is.
    fireEvent.dragEnter(transcript(), { dataTransfer: drag });
    expect(overlay()).not.toBeNull();
    // Moving from the column onto the portalled layer leaves the zone.
    vi.useFakeTimers();
    fireEvent.dragLeave(transcript(), { dataTransfer: drag, relatedTarget: screen.getByTestId('portal-body') });
    fireEvent.dragEnter(screen.getByTestId('portal-body'), { dataTransfer: drag, relatedTarget: transcript() });
    fireEvent.dragOver(screen.getByTestId('portal-body'), { dataTransfer: drag });
    act(() => vi.advanceTimersByTime(LEAVE_MS + 1));
    expect(overlay()).toBeNull();
  });
});

describe('ChatSurface: the overlay never sticks', () => {
  const start = () => {
    renderChat();
    fireEvent.dragEnter(transcript(), { dataTransfer: fileDrag([new File(['a'], 'a.png')]) });
    expect(overlay()).not.toBeNull();
  };

  it('Esc mid-drag', () => {
    start();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(overlay()).toBeNull();
  });

  it('the drag leaving the window (dragleave with nowhere to go), but not moving between the column\'s own children', () => {
    vi.useFakeTimers();
    start();
    // Child to child: the leave is followed by a dragover inside, which keeps it.
    fireEvent.dragLeave(transcript(), { dataTransfer: fileDrag([]) });
    fireEvent.dragOver(textarea(), { dataTransfer: fileDrag([]) });
    act(() => vi.advanceTimersByTime(LEAVE_MS * 3));
    expect(overlay()).not.toBeNull();
    // Out of the window: nothing follows.
    fireEvent.dragLeave(textarea(), { dataTransfer: fileDrag([]) });
    act(() => vi.advanceTimersByTime(LEAVE_MS + 1));
    expect(overlay()).toBeNull();
  });

  it('a drop elsewhere (the right panel), or a dragend', () => {
    start();
    fireEvent.drop(screen.getByTestId('right-panel'), { dataTransfer: fileDrag([new File(['a'], 'a.png')]) });
    expect(overlay()).toBeNull();
    fireEvent.dragEnter(transcript(), { dataTransfer: fileDrag([new File(['a'], 'a.png')]) });
    expect(overlay()).not.toBeNull();
    fireEvent.dragEnd(window);
    expect(overlay()).toBeNull();
  });

  it('the window losing focus', () => {
    start();
    fireEvent.blur(window);
    expect(overlay()).toBeNull();
  });

  it('a cancelled drag that sent nothing at all: gone once dragovers stop', () => {
    vi.useFakeTimers();
    start();
    act(() => vi.advanceTimersByTime(WATCHDOG_MS - 100));
    fireEvent.dragOver(transcript(), { dataTransfer: fileDrag([]) });   // still hovering: kept
    act(() => vi.advanceTimersByTime(WATCHDOG_MS - 100));
    expect(overlay()).not.toBeNull();
    act(() => vi.advanceTimersByTime(200));
    expect(overlay()).toBeNull();
  });

  it('the composer being disabled mid-drag', () => {
    const view = renderChat();
    fireEvent.dragEnter(transcript(), { dataTransfer: fileDrag([new File(['a'], 'a.png')]) });
    expect(overlay()).not.toBeNull();
    view.rerender(
      <>
        <ChatSurface enabled className="flex flex-col" data-testid="session-view">
          <div data-testid="transcript-scroll" tabIndex={-1} />
          <Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} disabledReason="Switching account…" />
        </ChatSurface>
        <aside data-testid="right-panel" />
      </>,
    );
    expect(overlay()).toBeNull();
  });
});

describe('Composer: a pasted image', () => {
  it('a clipboard image with no text becomes a chip through saveAttachment; a paste with text is left to the textarea', async () => {
    vi.spyOn(api, 'pathForFile').mockReturnValue('');
    renderChat();
    const shot = new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' });
    const withText = fireEvent.paste(textarea(), { clipboardData: { getData: (t: string) => (t === 'text/plain' ? 'hello' : ''), files: [shot] } });
    expect(withText).toBe(true);
    expect(fireEvent.paste(textarea(), { clipboardData: { getData: () => '', files: [shot] } })).toBe(false);
    const chip = await screen.findByTestId('composer-chip');
    expect(chip.getAttribute('data-kind')).toBe('image');
    expect(chip.getAttribute('title')).toMatch(new RegExp(`^/Users/alex/\\.muxcode/attachments/${CONV}/[0-9a-f]{16}-image\\.png$`));
  });
});

describe('ChatSurface: type to focus', () => {
  const press = (target: Element | Window, k: string, o: Record<string, unknown> = {}) => fireEvent.keyDown(target, { key: k, ...o });

  it('a printable key on the transcript focuses the composer with the caret after the draft, nothing selected, nothing replaced', () => {
    useSessionStore.getState().setDraft(CONV, 'Check the header');
    renderChat();
    transcript().focus();
    const notPrevented = press(transcript(), 'h');
    expect(notPrevented).toBe(true);             // the character itself is Chromium's to insert, into what now has focus
    expect(document.activeElement).toBe(textarea());
    expect(textarea().value).toBe('Check the header');
    expect([textarea().selectionStart, textarea().selectionEnd]).toEqual([16, 16]);
  });

  it('from the page body too, and for "/" and "@" (their menus open from the typed character)', () => {
    renderChat();
    for (const k of ['/', '@', 'H']) {
      (document.activeElement as HTMLElement | null)?.blur();
      press(document.body, k, k === 'H' ? { shiftKey: true } : {});
      expect(document.activeElement, k).toBe(textarea());
    }
  });

  it('not for space, a modifier, a named key, a composition, or an event already handled', () => {
    renderChat();
    transcript().focus();
    press(transcript(), ' ');
    press(transcript(), 'k', { metaKey: true });
    press(transcript(), 'c', { ctrlKey: true });
    press(transcript(), 'å', { altKey: true });
    press(transcript(), 'Enter');
    press(transcript(), 'a', { isComposing: true });
    const handled = new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true });
    handled.preventDefault();
    transcript().dispatchEvent(handled);
    expect(document.activeElement).toBe(transcript());
  });

  it('not from another text field (the commit box), nor while a dialog or popover is open', () => {
    renderChat();
    const commit = screen.getByRole('textbox', { name: 'Commit message' });
    commit.focus();
    press(commit, 'h');
    expect(document.activeElement).toBe(commit);

    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('role', 'dialog');
    transcript().focus();
    press(transcript(), 'h');
    expect(document.activeElement).toBe(transcript());
    dialog.remove();
    press(transcript(), 'h');
    expect(document.activeElement).toBe(textarea());
  });

  it('the inline permission / question card above the composer is part of the column, not a layer: it does not block it', () => {
    render(
      <ChatSurface enabled className="flex flex-col" data-testid="session-view">
        <div data-testid="transcript-scroll" tabIndex={-1} />
        {/* PermissionCard / QuestionCard on the session: an inline, non-modal alertdialog above the composer */}
        <div role="alertdialog" aria-modal="false" aria-label="Claude wants to run a command">
          <button type="button">Allow</button>
        </div>
        <Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} />
      </ChatSurface>,
    );
    transcript().focus();
    press(transcript(), 'w');
    expect(document.activeElement).toBe(textarea());
    // From the card's own button too.
    const allow = screen.getByRole('button', { name: 'Allow' });
    allow.focus();
    press(allow, 'w');
    expect(document.activeElement).toBe(textarea());
    // A non-modal dialog outside the column (the Changes panel's diff drawer, portalled over the chat) still blocks it.
    const drawer = document.body.appendChild(document.createElement('div'));
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'false');
    transcript().focus();
    press(transcript(), 'w');
    expect(document.activeElement).toBe(transcript());
    drawer.remove();
  });

  it('not on another tab, and not while the composer is disabled', () => {
    const view = renderChat({ enabled: false });
    transcript().focus();
    press(transcript(), 'h');
    expect(document.activeElement).toBe(transcript());
    view.unmount();
    renderChat({ disabledReason: 'Switching account…' });
    transcript().focus();
    press(transcript(), 'h');
    expect(document.activeElement).toBe(transcript());
  });

  it('a Composer outside any ChatSurface (Mission Control\'s reply box) never takes keys typed elsewhere', async () => {
    render(
      <>
        <div data-testid="inbox" tabIndex={-1} />
        <Composer conversationId={CONV} cwd={HARBOR} account={ACCOUNTS.work} layout="embedded" />
      </>,
    );
    const inbox = screen.getByTestId('inbox');
    inbox.focus();
    press(inbox, 'a');
    expect(document.activeElement).toBe(inbox);
    await waitFor(() => expect(textarea().value).toBe(''));
  });
});
