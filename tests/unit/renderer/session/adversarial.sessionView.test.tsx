// @vitest-environment jsdom
// Adversarial review of SessionView against the mock backend: a permission prompt only shows in its own conversation, the
// composer blocks while switching or limited (live phase only), and a transcript that fails to load says so. Placeholder data.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState } from '@shared/models';
import { SessionView } from '../../../../src/renderer/src/components/session/SessionView';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { installDomShims, resetSessionStore } from './fixtures';

beforeAll(async () => {
  installDomShims();
  await Promise.all([useAppStore.getState().load(), useAccountsStore.getState().load(), useUsageStore.getState().load(), useProjectsStore.getState().load()]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionStore();
  useUiStore.getState().closeAllOverlays();
});

async function renderSession(conversationId: string) {
  const view = render(<SessionView conversationId={conversationId} tab="chat" />);
  await waitFor(() => expect(['ready', 'error']).toContain(useSessionStore.getState().sessions[conversationId]?.status));
  return view;
}

const textarea = () => screen.getByRole('textbox', { name: 'Message Claude' }) as HTMLTextAreaElement;

describe('SessionView adversarial', () => {
  it('shows a permission request only in the conversation that asked', async () => {
    const other = await renderSession('conv-carer-home');
    // Another conversation's request arrives while this one is on screen.
    await act(async () => {
      await useSessionStore.getState().open('conv-availability');
    });
    expect(useSessionStore.getState().sessions['conv-availability']?.live?.pendingPermissions.length).toBeGreaterThan(0);
    expect(screen.queryByTestId('permission-prompt')).toBeNull();
    other.unmount();

    await renderSession('conv-availability');
    const prompt = await screen.findByTestId('permission-prompt');
    expect(prompt.textContent).toContain('Overwrite the generated migration?');
    expect(prompt.textContent).toContain('1 of 2');
  });

  it('blocks the composer while the session switches accounts', async () => {
    await renderSession('conv-pr-review');
    const live = useSessionStore.getState().sessions['conv-pr-review']!.live!;
    expect(textarea().disabled).toBe(false);
    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: { ...live, phase: 'switching' } satisfies LiveSessionState });
    });
    expect(textarea().disabled).toBe(true);
    expect(textarea().placeholder).toBe('Switching account…');
    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: { ...live, phase: 'idle' } });
    });
    expect(textarea().disabled).toBe(false);
  });

  it('a live session limit alone (no usage block yet) shows the banner and blocks the composer', async () => {
    await renderSession('conv-pr-review');
    const live = useSessionStore.getState().sessions['conv-pr-review']!.live!;
    const block = { accountId: live.accountId, kind: 'five_hour' as const, scope: 'account' as const, resetsAt: Date.now() + 42 * 60_000, observedAt: Date.now() };
    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: { ...live, phase: 'limited', limit: block } });
    });
    expect(screen.getByTestId('availability-banner').textContent).toMatch(/isn't available for new requests/);
    expect(textarea().disabled).toBe(true);
  });

  it('says the transcript could not be loaded (not "No messages yet") and retries', async () => {
    const open = vi.spyOn(api.conversations, 'open').mockRejectedValueOnce(new Error('transcript unreadable'));
    await renderSession('conv-token-sweep');
    expect(screen.getByText("Couldn't load this conversation")).toBeTruthy();
    expect(screen.getByText('transcript unreadable')).toBeTruthy();
    expect(screen.queryByText('No messages yet')).toBeNull();
    // The header still renders from the sidebar summary.
    expect(screen.getByTestId('session-title').textContent).toBe('Design tokens sweep');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Try again/ }));
    });
    await waitFor(() => expect(useSessionStore.getState().sessions['conv-token-sweep']?.status).toBe('ready'));
    expect(open).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Couldn't load this conversation")).toBeNull();
  });
});
