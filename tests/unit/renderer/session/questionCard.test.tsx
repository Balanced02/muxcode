// @vitest-environment jsdom
// Question card (TF 5.5): an AskUserQuestion request renders its questions (radio rows for a single choice, checkboxes for a multi-select, an
// "Other" field) instead of the generic Allow / Deny prompt, and answers with allow + answers; Skip (esc) answers with none.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState, PermissionRequest } from '@shared/models';
import { PermissionPrompt } from '../../../../src/renderer/src/components/session/PermissionPrompt';
import { api } from '../../../../src/renderer/src/lib/api';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomShims, resetSessionStore } from './fixtures';

const SIGN_IN = 'Which sign-in should the berth planner use?';
const SCREENS = 'Which screens need the new header?';
const question: PermissionRequest = {
  requestId: 'perm-question', toolName: 'AskUserQuestion', displayName: 'AskUserQuestion', toolUseId: 'toolu_question', requiresUserInteraction: true,
  input: {
    questions: [
      { question: SIGN_IN, header: 'Sign-in', multiSelect: false,
        options: [{ label: 'Harbour account', description: 'One sign-in for every berth' }, { label: 'Email link', description: 'A link per visitor' }] },
      { question: SCREENS, header: 'Screens', multiSelect: true, options: [{ label: 'Home' }, { label: 'Berths' }, { label: 'Settings' }] },
    ],
  },
};

beforeAll(installDomShims);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

function setup(request: PermissionRequest = question) {
  resetSessionStore();
  const live: LiveSessionState = { conversationId: 'conv-1', phase: 'requires_action', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: [request] };
  useSessionStore.setState({ sessions: { 'conv-1': { status: 'ready', items: [], index: {}, live } } });
  const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
  function Harness() {
    const pending = useSessionStore((s) => s.sessions['conv-1']?.live?.pendingPermissions ?? []);
    return <PermissionPrompt conversationId="conv-1" requests={pending} />;
  }
  render(<Harness />);
  return { respond };
}

describe('question card', () => {
  it('renders every question with its options (radio / checkbox) and an Other field, not the generic Allow / Deny prompt', () => {
    setup();
    expect(screen.getByTestId('question-card')).toBeTruthy();
    expect(screen.getByText('Claude has 2 questions')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Allow/ })).toBeNull();
    const single = screen.getByRole('radiogroup', { name: SIGN_IN });
    expect(within(single).getAllByRole('radio').map((r) => r.textContent)).toEqual(['Harbour accountOne sign-in for every berth', 'Email linkA link per visitor']);
    const multi = screen.getByRole('group', { name: SCREENS });
    expect(within(multi).getAllByRole('checkbox')).toHaveLength(3);
    expect(screen.getByRole('textbox', { name: `Other answer: ${SIGN_IN}` })).toBeTruthy();
    expect((screen.getByTestId('question-submit') as HTMLButtonElement).disabled).toBe(true);   // nothing answered yet
  });

  it('Submit sends allow with the answers: one choice, several choices joined, typed text replacing a single choice', async () => {
    const { respond } = setup();
    fireEvent.click(screen.getByRole('radio', { name: /Harbour account/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Home' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Home' }));      // toggled off again
    fireEvent.click(screen.getByRole('checkbox', { name: 'Berths' }));
    expect(screen.getByRole('radio', { name: /Harbour account/ }).getAttribute('aria-checked')).toBe('true');
    await act(async () => {
      fireEvent.click(screen.getByTestId('question-submit'));
    });
    expect(respond).toHaveBeenLastCalledWith('conv-1', 'perm-question', { behavior: 'allow', answers: { [SIGN_IN]: 'Harbour account', [SCREENS]: 'Settings, Berths' } });
    expect(screen.queryByTestId('question-card')).toBeNull();            // answered: the request leaves the queue at once

    cleanup();
    const again = setup();
    fireEvent.click(screen.getByRole('radio', { name: /Harbour account/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Berths' }));
    const other = screen.getByRole('textbox', { name: `Other answer: ${SIGN_IN}` });
    fireEvent.change(other, { target: { value: 'Ask me after the demo' } });
    expect(screen.getByRole('radio', { name: /Harbour account/ }).getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.keyDown(other, { key: 'Enter' });                         // ↵ in the Other field submits
    });
    expect(again.respond).toHaveBeenLastCalledWith('conv-1', 'perm-question', { behavior: 'allow', answers: { [SIGN_IN]: 'Ask me after the demo', [SCREENS]: 'Settings, Berths' } });
  });

  it('Skip and esc answer with no answers (Claude is told the user did not answer); ↵ with nothing chosen does nothing', async () => {
    const { respond } = setup();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(respond).toHaveBeenLastCalledWith('conv-1', 'perm-question', { behavior: 'allow', answers: {} });

    cleanup();
    const again = setup();
    await act(async () => {
      fireEvent.click(screen.getByTestId('question-skip'));
    });
    expect(again.respond).toHaveBeenCalledWith('conv-1', 'perm-question', { behavior: 'allow', answers: {} });
  });

  it('↵ outside a field submits once something is chosen; an unparseable AskUserQuestion input keeps the generic prompt', async () => {
    const { respond } = setup();
    fireEvent.click(screen.getByRole('radio', { name: /Email link/ }));
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).toHaveBeenLastCalledWith('conv-1', 'perm-question', { behavior: 'allow', answers: { [SIGN_IN]: 'Email link' } });
    cleanup();
    setup({ ...question, input: { questions: 'not a list' } });
    expect(screen.queryByTestId('question-card')).toBeNull();
    expect(screen.getByRole('button', { name: /^Allow/ })).toBeTruthy();
  });
});
