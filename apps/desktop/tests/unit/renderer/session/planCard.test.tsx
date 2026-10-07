// @vitest-environment jsdom
// Plan-approval card (PERMISSION_SPEC §C): when the pending request is ExitPlanMode the prompt renders a plan CARD (not the generic
// tool prompt) with the plan markdown from the latest assistant text and three actions, each answering with the exact host answers.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { LiveSessionState, PermissionRequest } from '@shared/models';
import { PermissionPrompt } from '../../../../src/renderer/src/components/session/PermissionPrompt';
import { api } from '../../../../src/renderer/src/lib/api';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomShims, resetSessionStore, text } from './fixtures';

const PLAN_TEXT = "Here's the plan:\n\n1. Extract the header spacing.\n2. Add useBreakpoint.\n3. Update the snapshot tests.";
const exitPlan: PermissionRequest = {
  requestId: 'perm-plan', toolName: 'ExitPlanMode', displayName: 'Exit plan mode', toolUseId: 'toolu_plan', input: {},
  title: 'Ready to start?',
  suggestions: [
    { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
    { type: 'setMode', mode: 'default', destination: 'session' },
  ],
};
const AUTO_ACCEPT = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] };
const ASK = { behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }] };

beforeAll(installDomShims);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

function setup(items: ChatItem[] = [text('a-plan', PLAN_TEXT)], request: PermissionRequest = exitPlan) {
  resetSessionStore();
  const live: LiveSessionState = { conversationId: 'conv-1', phase: 'requires_action', mode: 'chat', accountId: 'acc-claude', permissionMode: 'plan', pendingPermissions: [request] };
  useSessionStore.setState({ sessions: { 'conv-1': { status: 'ready', items, index: {}, live } } });
  const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
  function Harness() {
    const pending = useSessionStore((s) => s.sessions['conv-1']?.live?.pendingPermissions ?? []);
    return <PermissionPrompt conversationId="conv-1" requests={pending} />;
  }
  render(<Harness />);
  return { respond };
}

describe('plan card', () => {
  beforeEach(() => resetSessionStore());

  it('renders the plan card with the plan markdown from the latest assistant text (not the generic tool prompt)', () => {
    setup();
    expect(screen.getByTestId('plan-card')).toBeTruthy();
    expect(screen.getByTestId('plan-body').textContent).toContain('Extract the header spacing');
    expect(screen.getByTestId('plan-approve-auto')).toBeTruthy();
    expect(screen.getByTestId('plan-approve-ask')).toBeTruthy();
    expect(screen.getByTestId('plan-keep-planning')).toBeTruthy();
    // it is the plan card, not the generic tool prompt (no "Always allow")
    expect(screen.queryByRole('button', { name: /Always allow/ })).toBeNull();
  });

  it('"Approve & auto-accept edits" answers allow + setMode acceptEdits', async () => {
    const { respond } = setup();
    await act(async () => {
      fireEvent.click(screen.getByTestId('plan-approve-auto'));
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-plan', AUTO_ACCEPT);
  });

  it('"Approve & ask before edits" answers allow + setMode default', async () => {
    const { respond } = setup();
    await act(async () => {
      fireEvent.click(screen.getByTestId('plan-approve-ask'));
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-plan', ASK);
  });

  it('"Keep planning" denies with a feedback message (mode stays plan)', async () => {
    const { respond } = setup();
    await act(async () => {
      fireEvent.click(screen.getByTestId('plan-keep-planning'));
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-plan', { behavior: 'deny', message: expect.any(String) });
  });

  // Each answer removes the pending request (the store never answers twice), so each key gets its own freshly-rendered card.
  it('keyboard ↵ approves & auto-accepts edits', async () => {
    const { respond } = setup();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-plan', AUTO_ACCEPT);
  });

  it('keyboard ⌘↵ approves & asks before edits', async () => {
    const { respond } = setup();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-plan', ASK);
  });

  it('keyboard esc keeps planning (deny)', async () => {
    const { respond } = setup();
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-plan', { behavior: 'deny', message: expect.any(String) });
  });

  it('default_to_no (TF 5.5): Keep planning first and the default, the approvals on no key — ↵ and ⌘↵ approve nothing', async () => {
    // Main keeps no suggestions on a suppressed request; the two session-scoped answers still approve the plan.
    const { respond } = setup(undefined, { ...exitPlan, defaultToNo: true, suppressAlwaysAllowRule: true, suggestions: undefined });
    const buttons = screen.getAllByRole('button');
    expect(buttons.indexOf(screen.getByTestId('plan-keep-planning'))).toBeLessThan(buttons.indexOf(screen.getByTestId('plan-approve-auto')));
    expect(screen.getByTestId('plan-approve-auto').className).not.toContain('bg-primary');
    expect(screen.getByTestId('plan-approve-auto').getAttribute('aria-keyshortcuts')).toBeNull();
    expect(screen.getByTestId('plan-approve-ask').getAttribute('aria-keyshortcuts')).toBeNull();
    expect(screen.getByTestId('plan-keep-planning').getAttribute('aria-keyshortcuts')).toBe('Escape');
    let notSwallowed: boolean[] = [];
    await act(async () => {
      notSwallowed = [fireEvent.keyDown(window, { key: 'Enter' }), fireEvent.keyDown(window, { key: 'Enter', metaKey: true })];
    });
    expect(notSwallowed).toEqual([false, false]);   // both swallowed, so an empty composer takes no new line from either
    expect(respond).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('plan-approve-ask'));
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-plan', ASK);
  });

  it('falls back to a prompt when no assistant plan text is in the transcript', () => {
    setup([]);
    expect(screen.getByTestId('plan-card')).toBeTruthy();
    expect(screen.queryByTestId('plan-body')).toBeNull();
    expect(screen.getByText(/Approve the plan to let it act/)).toBeTruthy();
  });
});
