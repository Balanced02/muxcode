// @vitest-environment jsdom
// Permission card (DESIGN §6.1): ↵ allows, esc denies, not while typing or inside an overlay; Always allow only with suggestions the
// CLI did not suppress; default_to_no puts Deny first and takes ↵ away (TF 5.5); queue count; diff preview for edits.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveSessionState, PermissionRequest } from '@shared/models';
import { PermissionPrompt } from '../../../../src/renderer/src/components/session/PermissionPrompt';
import { api } from '../../../../src/renderer/src/lib/api';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { HARBOR, installDomShims, resetSessionStore } from './fixtures';

beforeAll(installDomShims);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useUiStore.getState().closeAllOverlays();
});

const bash: PermissionRequest = {
  requestId: 'perm-1', toolName: 'Bash', displayName: 'Bash', toolUseId: 'toolu_1', title: 'Overwrite the generated migration?',
  input: { command: 'npm run db:generate -- --force', description: 'Regenerate the availability migration' },
};
const edit: PermissionRequest = {
  requestId: 'perm-2', toolName: 'Edit', toolUseId: 'toolu_2',
  input: { file_path: `${HARBOR}/src/sync/availability.ts`, old_string: "export const RETRIES = 1;", new_string: 'export const RETRIES = 3;' },
  suggestions: [{ type: 'addRules', rules: [{ toolName: 'Edit' }], behavior: 'allow', destination: 'session' }],
};

function setup(requests: PermissionRequest[], cwd?: string) {
  resetSessionStore();
  const live: LiveSessionState = { conversationId: 'conv-1', phase: 'requires_action', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: requests };
  useSessionStore.setState({ sessions: { 'conv-1': { status: 'ready', items: [], index: {}, live } } });
  const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
  function Harness() {
    const pending = useSessionStore((s) => s.sessions['conv-1']?.live?.pendingPermissions ?? []);
    return <PermissionPrompt conversationId="conv-1" requests={pending} />;
  }
  const chat = { conversationId: 'conv-1', cwd, userInitial: 'A', focusBanner: () => false };
  render(cwd ? <SessionChatProvider value={chat}><Harness /></SessionChatProvider> : <Harness />);
  return { respond };
}

describe('PermissionPrompt keyboard shortcuts', () => {
  beforeEach(() => resetSessionStore());

  it('↵ allows the first request and the next one in the queue shows', async () => {
    const { respond } = setup([bash, edit]);
    expect(screen.getByText('1 of 2')).toBeTruthy();
    expect(screen.getByText('Overwrite the generated migration?')).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-1', { behavior: 'allow' });
    expect(screen.queryByText('1 of 2')).toBeNull();
    expect(screen.getByText('Allow Claude to use Edit?')).toBeTruthy();
  });

  it('esc denies', async () => {
    const { respond } = setup([bash]);
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-1', { behavior: 'deny', message: expect.any(String) });
    expect(screen.queryByTestId('permission-prompt')).toBeNull();
  });

  it('ignores ↵ while typing in a non-empty field, with modifiers, or while an overlay is open', async () => {
    const { respond } = setup([bash]);
    const input = document.createElement('textarea');
    input.setAttribute('data-permission-keys', 'composer');   // the composer
    input.value = 'still typing';
    document.body.appendChild(input);
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      fireEvent.keyDown(window, { key: 'Enter', shiftKey: true });
      fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    });
    expect(respond).not.toHaveBeenCalled();
    useUiStore.getState().setPaletteOpen(true);
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(respond).not.toHaveBeenCalled();
    useUiStore.getState().setPaletteOpen(false);
    input.value = '';
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });   // an empty composer passes ↵ to the prompt
    });
    expect(respond).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it('esc and ↵ in another text field (the commit message box) never answer the prompt', async () => {
    const { respond } = setup([bash]);
    const commit = document.createElement('textarea');
    commit.setAttribute('aria-label', 'Commit message');
    commit.value = 'Fix the availability sync';
    document.body.appendChild(commit);
    const search = document.createElement('input');
    document.body.appendChild(search);
    await act(async () => {
      fireEvent.keyDown(commit, { key: 'Escape' });
      fireEvent.keyDown(commit, { key: 'Enter' });
    });
    commit.value = '';
    await act(async () => {
      fireEvent.keyDown(commit, { key: 'Enter' });   // an empty commit box is not the composer: no allow
      fireEvent.keyDown(commit, { key: 'Escape' });
      fireEvent.keyDown(search, { key: 'Escape' });
      fireEvent.keyDown(search, { key: 'Enter' });
    });
    expect(respond).not.toHaveBeenCalled();
    expect(screen.getByText('Overwrite the generated migration?')).toBeTruthy();
    // The composer still hands esc to the prompt.
    const composer = document.createElement('textarea');
    composer.setAttribute('data-permission-keys', 'composer');
    document.body.appendChild(composer);
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-1', { behavior: 'deny', message: expect.any(String) });
    commit.remove();
    search.remove();
    composer.remove();
  });

  it('ignores a key the page already handled (e.g. esc closing the mention popover)', async () => {
    const { respond } = setup([bash]);
    const onKey = (e: KeyboardEvent) => e.preventDefault();
    document.body.addEventListener('keydown', onKey);
    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    document.body.removeEventListener('keydown', onKey);
    expect(respond).not.toHaveBeenCalled();
  });

  it('offers the suggestions only when there are some, named by how long they last, and sends them as updatedPermissions', async () => {
    setup([bash]);
    expect(screen.queryByRole('button', { name: /Always allow|for this session/ })).toBeNull();
    cleanup();
    vi.restoreAllMocks();
    const { respond } = setup([edit]);
    fireEvent.click(screen.getByRole('button', { name: 'Allow for this session' }));   // a session-only rule is not "always"
    await act(async () => {});
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-2', { behavior: 'allow', updatedPermissions: edit.suggestions });
    cleanup();
    vi.restoreAllMocks();
    setup([{ ...edit, suggestions: [{ type: 'addRules', rules: [{ toolName: 'Edit' }], behavior: 'allow', destination: 'localSettings' }] }]);
    expect(screen.getByRole('button', { name: 'Always allow' })).toBeTruthy();
    cleanup();
    vi.restoreAllMocks();
    // Claude in Chrome asks per site (TF 5.13): the button names the site.
    setup([{
      requestId: 'perm-3', toolName: 'mcp__claude-in-chrome__computer', displayName: 'computer', toolUseId: 'toolu_3',
      input: { action: 'left_click', coordinate: [412, 318], tabId: 7 }, description: 'Allow Claude in Chrome to click on example.com?',
      suggestions: [{ type: 'addRules', rules: [{ toolName: 'ClaudeInChromeDomain', ruleContent: 'example.com' }], behavior: 'allow', destination: 'session' }],
    }]);
    expect(screen.getByRole('button', { name: 'Allow on example.com for this session' })).toBeTruthy();
    expect(screen.getByText('Allow Claude in Chrome to click on example.com?')).toBeTruthy();
    expect(screen.getByRole('alertdialog', { name: 'Allow Claude to use Chrome?' })).toBeTruthy();
    expect(screen.getByTestId('permission-prompt').textContent).toContain('click (412, 318)');
  });

  it('lists every file of an agent browser upload in full, each relative to the session folder', () => {
    // The target row would truncate all but the first path, hiding where the other files come from (§5.19).
    setup([{
      requestId: 'perm-4', toolName: 'mcp__muxcode-browser__upload_file', displayName: 'Browser', toolUseId: 'toolu_4',
      title: 'Allow Claude to use the browser?', description: 'Allow Claude to upload berths-overview.png, master.key on example.com?',
      input: { ref: 'e3', paths: [`${HARBOR}/public/images/marketing/berths-overview.png`, `${HARBOR}/config/credentials/master.key`] },
      paths: [`${HARBOR}/public/images/marketing/berths-overview.png`, `${HARBOR}/config/credentials/master.key`],
      blockedPath: `${HARBOR}/public/images/marketing/berths-overview.png, ${HARBOR}/config/credentials/master.key`,
    }], HARBOR);
    const files = screen.getByRole('list', { name: 'Files' });
    expect([...files.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'public/images/marketing/berths-overview.png', 'config/credentials/master.key',
    ]);
    expect(screen.getByTestId('permission-prompt').textContent).toContain('2 files');
  });

  it('previews an edit as a diff', () => {
    setup([edit]);
    const diff = screen.getByTestId('diff-view');
    expect([...diff.querySelectorAll('[data-kind]')].map((r) => r.getAttribute('data-kind'))).toEqual(['del', 'add']);
  });

  it('offers no lasting answer on a request the CLI suppresses it for, even with suggestions (TF 5.5)', () => {
    setup([{ ...edit, suppressAlwaysAllowRule: true }]);
    expect(screen.getByRole('button', { name: /^Allow/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Always allow|for this session/ })).toBeNull();
  });

  it('default_to_no: Deny first and on esc, Allow neither primary nor on ↵ — ↵ in the empty composer does nothing (TF 5.5)', async () => {
    const { respond } = setup([{ ...bash, defaultToNo: true, suppressAlwaysAllowRule: true }]);
    const buttons = screen.getAllByRole('button');
    const allow = screen.getByRole('button', { name: 'Allow' });
    const deny = screen.getByRole('button', { name: /^Deny/ });
    expect(buttons.indexOf(deny)).toBeLessThan(buttons.indexOf(allow));
    expect(allow.className).not.toContain('bg-primary');
    expect(allow.getAttribute('aria-keyshortcuts')).toBeNull();
    expect(allow.textContent).toBe('Allow');
    expect(deny.getAttribute('aria-keyshortcuts')).toBe('Escape');
    expect(screen.getByTestId('permission-deliberate').textContent).toBe('Claude Code asks you to confirm this one deliberately.');
    const composer = document.createElement('textarea');
    composer.setAttribute('data-permission-keys', 'composer');
    document.body.appendChild(composer);
    let typed = true;
    await act(async () => {
      typed = fireEvent.keyDown(composer, { key: 'Enter' });   // false: swallowed, so the empty composer takes no new line
      fireEvent.keyDown(window, { key: 'Enter' });
    });
    expect(typed).toBe(false);
    expect(respond).not.toHaveBeenCalled();
    expect(screen.getByTestId('permission-prompt')).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'Escape' });
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-1', { behavior: 'deny', message: expect.any(String) });
    composer.remove();
  });

  it('default_to_no: a click on Allow still allows', async () => {
    const { respond } = setup([{ ...bash, defaultToNo: true }]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    });
    expect(respond).toHaveBeenCalledWith('conv-1', 'perm-1', { behavior: 'allow' });
  });

  it('restores the request when answering fails', async () => {
    const { respond } = setup([bash]);
    respond.mockRejectedValueOnce(new Error('session closed'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /^Deny/ }));
    });
    expect(screen.getByText('Overwrite the generated migration?')).toBeTruthy();
  });
});
