// @vitest-environment jsdom
// Claude in Chrome in the renderer (DESIGN §6.13, TF 5.13) against the mock backend: the toolbar Browser chip's Claude in Chrome status and
// popover section (browsers, pick one, check again, turn off/on), browser actions named in tool rows with screenshots that open larger, and
// Settings' default for new sessions. conv-onboarding-copy is the mock's Chrome session (two connected browsers, a turn with screenshots).
// The chip's agent browser part is agentBrowserChip.test.tsx. Placeholder data only.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppSettings, LiveSessionState } from '@shared/models';
import { SessionView } from '../../../../src/renderer/src/components/session/SessionView';
import { SettingsView } from '../../../../src/renderer/src/components/settings/SettingsView';
import { api } from '../../../../src/renderer/src/lib/api';
import { emitLocalMuxEvent } from '../../../../src/renderer/src/lib/events';
import { useAccountsStore } from '../../../../src/renderer/src/state/accountsStore';
import { useAppStore } from '../../../../src/renderer/src/state/appStore';
import { useProjectsStore } from '../../../../src/renderer/src/state/projectsStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { useUsageStore } from '../../../../src/renderer/src/state/usageStore';
import { installDomShims, resetSessionStore } from './fixtures';

const CHROME_CONV = 'conv-onboarding-copy';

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
  await waitFor(() => expect(useSessionStore.getState().sessions[conversationId]?.status).toBe('ready'));
  return view;
}

/** The chip's aria-label ends with the Claude in Chrome part ("Agent browser: off. Claude in Chrome: connected"). */
const chromeLabel = () => screen.getByTestId('browser-indicator').getAttribute('aria-label')!.split('. ').at(-1);

/** Opens the Browser chip's popover and returns its Claude in Chrome section. */
async function openChromePopover(): Promise<HTMLElement> {
  const chip = screen.getByTestId('browser-indicator');
  await act(async () => {
    fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
    fireEvent.click(chip);
  });
  return within(await screen.findByTestId('browser-popover')).getByTestId('chrome-section');
}

describe('Claude in Chrome in the toolbar Browser chip', () => {
  it('a connected session lists its browsers with the one in use; Use picks another; Check again asks the session', async () => {
    await renderSession(CHROME_CONV);
    expect(screen.getByTestId('browser-indicator').getAttribute('aria-label')).toContain('Claude in Chrome: connected');
    expect(chromeLabel()).toBe('Claude in Chrome: connected');
    expect(screen.getByTestId('browser-indicator').textContent).toBe('Chrome');
    const popover = await openChromePopover();
    expect(within(popover).getByRole('switch', { name: 'Claude in Chrome' }).getAttribute('aria-checked')).toBe('true');
    const list = within(popover).getByRole('list', { name: 'Connected browsers' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/Chrome · Client work.*macOS · this Mac.*In use/),
      expect.stringMatching(/Chrome · Review.*Use$/),
    ]);

    const select = vi.spyOn(api.conversations, 'selectChromeBrowser');
    await act(async () => {
      fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Use' }));
    });
    expect(select).toHaveBeenCalledWith(CHROME_CONV, 'chrome-client-review');
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Connected browsers' })).getAllByRole('listitem')[1]!.textContent).toMatch(/In use$/));

    const check = vi.spyOn(api.conversations, 'checkChrome');
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('chrome-section')).getByRole('button', { name: 'Check again' }));
    });
    expect(check).toHaveBeenCalledWith(CHROME_CONV);
  });

  it('no browser connected: says which account to sign in with and links the extension; unavailable shows the reason', async () => {
    await renderSession(CHROME_CONV);
    const live = useSessionStore.getState().sessions[CHROME_CONV]!.live!;
    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: { ...live, chrome: { launched: true, status: 'not_connected', message: 'Browser extension is not connected.', checkedAt: Date.now() } } satisfies LiveSessionState });
    });
    expect(chromeLabel()).toBe('Claude in Chrome: no browser connected');
    const popover = await openChromePopover();
    expect(within(popover).getByTestId('chrome-status').textContent).toMatch(/No Chrome is connected for .+\. Open Chrome, add Claude in Chrome and sign in to it with that account\./);
    const open = vi.spyOn(api.app, 'openExternal').mockResolvedValue(undefined);
    fireEvent.click(within(popover).getByRole('button', { name: 'Get the extension' }));
    expect(open).toHaveBeenCalledWith('https://claude.ai/chrome');

    await act(async () => {
      emitLocalMuxEvent({ type: 'session.state', state: { ...live, chrome: { launched: true, status: 'unavailable', message: 'MCP server not connected: claude-in-chrome', checkedAt: Date.now() } } satisfies LiveSessionState });
    });
    expect(screen.getByTestId('chrome-status').textContent).toContain("Claude in Chrome isn't available in this session.");
    expect(screen.getByTestId('chrome-status').textContent).toContain('MCP server not connected: claude-in-chrome');
  });

  it('turning it off calls setChrome at once (the chip reads off); a session without a process says Chrome connects when it starts', async () => {
    await renderSession(CHROME_CONV);
    const set = vi.spyOn(api.conversations, 'setChrome');
    const popover = await openChromePopover();
    await act(async () => {
      fireEvent.click(within(popover).getByRole('switch', { name: 'Claude in Chrome' }));
    });
    expect(set).toHaveBeenCalledWith(CHROME_CONV, false);
    await waitFor(() => expect(chromeLabel()).toBe('Claude in Chrome: off'));
    cleanup();

    // A session with no process (conv-expo-sdk): turned on, there is nothing to check until it starts.
    await renderSession('conv-expo-sdk');
    expect(chromeLabel()).toBe('Claude in Chrome: off');
    expect(screen.getByTestId('browser-indicator').textContent).toBe('Browser');
    await act(async () => {
      await api.conversations.setChrome('conv-expo-sdk', true);
    });
    await waitFor(() => expect(chromeLabel()).toBe('Claude in Chrome: on, connects when the session starts'));
    const pop = await openChromePopover();
    expect(within(pop).getByTestId('chrome-status').textContent).toBe('On. Chrome connects when the session starts.');
  });
});

describe('Claude in Chrome tool rows', () => {
  it('names each browser action, counts screenshots, and opens a screenshot in a dialog', async () => {
    await renderSession(CHROME_CONV);
    const row = (tool: string, n = 0) => document.querySelectorAll<HTMLElement>(`[data-tool="mcp__claude-in-chrome__${tool}"]`)[n]!;
    expect(row('navigate').textContent).toMatch(/^Chrome\s*staging\.harbor\.example\.com\/onboarding/);
    expect(row('find').textContent).toContain('Continue button');
    expect(row('computer', 1).textContent).toContain('click ref_12');
    const shot = row('computer', 0);
    expect(shot.textContent).toMatch(/Chrome\s*screenshot\s*screenshot/);

    fireEvent.click(within(shot).getByRole('button', { expanded: false }));
    const thumbs = within(shot).getByTestId('tool-images');
    const img = thumbs.querySelector('img')!;
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
    await act(async () => {
      fireEvent.click(within(thumbs).getByRole('button', { name: 'Open image' }));
    });
    expect(shot.textContent).not.toContain('[image]');   // the thumbnail stands for the placeholder text
    const dialog = await screen.findByTestId('tool-image-dialog');
    expect(dialog.querySelector('img')!.getAttribute('src')).toBe(img.getAttribute('src'));
  });
});

describe('Settings › Browser', () => {
  it('Claude in Chrome for new sessions saves claudeInChrome', async () => {
    const settings = useAppStore.getState().settings as AppSettings;
    render(<SettingsView />);
    const update = vi.spyOn(api.app, 'updateSettings').mockResolvedValue({ ...settings, claudeInChrome: true });
    const toggle = screen.getByRole('switch', { name: 'Claude in Chrome for new sessions' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(update).toHaveBeenCalledWith({ claudeInChrome: true });
    expect(screen.getByRole('region', { name: 'Browser' }).textContent).toContain('Get the extension');
  });
});
