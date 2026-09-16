// @vitest-environment jsdom
// Composer (DESIGN §4): ↵ sends / ⇧↵ newline, @ mention popover over files.search inserting a file chip, chips sent as trailing
// @-mentions, stop while running (esc interrupts), disabled when the account can't take requests.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Composer, activeMention } from '../../../../src/renderer/src/components/session/Composer';
import { api } from '../../../../src/renderer/src/lib/api';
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
