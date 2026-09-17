// @vitest-environment jsdom
// Agent browser in the transcript and the permission card (ARCHITECTURE §5.19, DESIGN §6.14, TF 5.14) against the mock backend: rows read
// "Browser" with what each muxcode-browser tool did, a screenshot row expands to its thumbnail, and a request on a new site offers
// "Allow on <site> for this session", which sends the site suggestion back. conv-calendar-import is the mock's agent browser session.
// Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState, PermissionRequest } from '@shared/models';
import { PermissionPrompt } from '../../../../src/renderer/src/components/session/PermissionPrompt';
import { SessionView } from '../../../../src/renderer/src/components/session/SessionView';
import { toolIcon } from '../../../../src/renderer/src/components/session/chat/ToolCard';
import { api } from '../../../../src/renderer/src/lib/api';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { installDomShims, resetSessionStore } from './fixtures';

const BROWSER_CONV = 'conv-calendar-import';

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

describe('agent browser tool rows', () => {
  it('names each browser action under "Browser" and expands a screenshot to its thumbnail', async () => {
    render(<SessionView conversationId={BROWSER_CONV} tab="chat" />);
    await waitFor(() => expect(useSessionStore.getState().sessions[BROWSER_CONV]?.status).toBe('ready'));
    const row = (tool: string) => document.querySelector<HTMLElement>(`[data-tool="mcp__muxcode-browser__${tool}"]`)!;
    expect(row('navigate').textContent).toMatch(/^Browser\s*calendar\.example\.com\/team\/harbor/);
    expect(row('snapshot').textContent).toMatch(/^Browser\s*read the page/);
    expect(row('click').textContent).toMatch(/^Browser\s*Pontoon inspection/);

    const shot = row('screenshot');
    expect(shot.textContent).toMatch(/^Browser\s*screenshot\s*screenshot/);
    expect(within(shot).queryByTestId('tool-images')).toBeNull();
    fireEvent.click(within(shot).getByRole('button', { expanded: false }));
    const img = within(shot).getByTestId('tool-images').querySelector('img')!;
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('uses the Claude in Chrome window icon', () => {
    expect(toolIcon('mcp__muxcode-browser__click')).toBe(toolIcon('mcp__claude-in-chrome__computer'));
    expect(toolIcon('mcp__muxcode-browser__click')).not.toBe(toolIcon('mcp__linear__get_issue'));
  });
});

describe('agent browser permission card', () => {
  const request: PermissionRequest = {
    requestId: 'perm-browser-1', toolName: 'mcp__muxcode-browser__click', displayName: 'Browser', toolUseId: 'toolu_browser_click',
    title: 'Allow Claude to use the browser?', description: 'Allow Claude to click on calendar.example.com?',
    input: { ref: 'e9', element: 'Pontoon inspection' },
    suggestions: [{ type: 'muxcodeBrowserSite', site: 'calendar.example.com', destination: 'session' }],
  };

  function setup(requests: PermissionRequest[]) {
    const live: LiveSessionState = { conversationId: 'conv-1', phase: 'requires_action', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: requests };
    useSessionStore.setState({ sessions: { 'conv-1': { status: 'ready', items: [], index: {}, live } } });
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    function Harness() {
      const pending = useSessionStore((s) => s.sessions['conv-1']?.live?.pendingPermissions ?? []);
      return <PermissionPrompt conversationId="conv-1" requests={pending} />;
    }
    render(<Harness />);
    return { respond };
  }

  it('names the browser and the site; the site button approves it for the session', async () => {
    const { respond } = setup([request]);
    expect(screen.getByRole('alertdialog', { name: 'Allow Claude to use the browser?' })).toBeTruthy();
    expect(screen.getByText('Allow Claude to click on calendar.example.com?')).toBeTruthy();
    expect(screen.getByTestId('permission-prompt').textContent).toMatch(/Browser\s*Pontoon inspection/);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Allow on calendar.example.com for this session' }));
    });
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-browser-1', { behavior: 'allow', updatedPermissions: request.suggestions });
  });

  it('reads "Browser" without a displayName, or with the bare tool name as one', () => {
    const { displayName: _omit, title: _title, ...bare } = request;
    setup([bare]);
    expect(screen.getByRole('alertdialog', { name: 'Allow Claude to use Browser?' })).toBeTruthy();
    expect(screen.getByTestId('permission-prompt').textContent).toMatch(/Browser\s*Pontoon inspection/);
    cleanup();
    vi.restoreAllMocks();
    setup([{ ...bare, displayName: 'click' }]);
    expect(screen.getByRole('alertdialog', { name: 'Allow Claude to use Browser?' })).toBeTruthy();
  });
});
