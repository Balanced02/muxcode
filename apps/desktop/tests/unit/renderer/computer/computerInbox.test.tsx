// @vitest-environment jsdom
// A computer card in Mission Control's inbox (DESIGN §6.8, plan §6.2): the row reads "Computer Figma · click", the detail shows the same
// card as the session, `a` allows the level its radio shows (never a plain allow; Claude asked to click, so Click), `d` denies, and there
// is no ⇧A "allow for this session" — a computer grant is always one level for one app. The mock's helper has no Accessibility yet, so the
// card says clicking needs it, with the button. `?computer=card-click` puts the card in "Import from calendar".
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  window.location.hash = '#/mission?computer=card-click&view=inbox';
});

import { MissionControlView } from '../../../../src/renderer/src/components/mission/MissionControlView';
import { DECISION_ARM_MS } from '../../../../src/renderer/src/components/mission/inbox/inboxLayout';
import { alwaysAllowDecision, alwaysAllowLabel } from '../../../../src/renderer/src/components/session/permissionDecisions';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { readLocation } from '../../../../src/renderer/src/lib/router';
import { useMissionStore } from '../../../../src/renderer/src/state/missionStore';
import { useSessionStore } from '../../../../src/renderer/src/state/sessionStore';
import { useUiStore } from '../../../../src/renderer/src/state/uiStore';
import { installDomPolyfills, loadMockStores } from '../switching/helpers';

const CONV = 'conv-calendar-import';
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const press = (key: string, o: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(document.activeElement ?? document.body, { key, ...o });
const row = () => screen.getAllByTestId('inbox-item').find((r) => r.getAttribute('data-conversation-id') === CONV)!;
const FIGMA_SEE = { type: 'muxcodeComputerGrant', bundleId: 'com.figma.Desktop', teamId: 'EXAMPLETM1', level: 'see', destination: 'session' };
const FIGMA_CLICK = { ...FIGMA_SEE, level: 'click' };

async function mountAtCard() {
  window.location.hash = '#/mission?computer=card-click&view=inbox';
  useUiStore.getState().setLocation(readLocation());
  render(<TooltipProvider><MissionControlView /></TooltipProvider>);
  await sleep(DECISION_ARM_MS + 80);
  await act(async () => {
    fireEvent.click(row());
  });
  await sleep(DECISION_ARM_MS + 80);
  await waitFor(() => expect(screen.getByTestId('inbox-detail').querySelector('[data-kind="computer"]')).toBeTruthy());
}

let disconnect: () => void;
beforeAll(async () => {
  installDomPolyfills();
  disconnect = await loadMockStores();
});
afterAll(() => disconnect());
beforeEach(() => {
  window.localStorage.clear();
  useSessionStore.setState({ sessions: {}, drafts: {}, sending: {} });
  useMissionStore.setState({ selectedId: undefined, selectionVersion: 0, cleared: [], dismissedErrors: [], announcement: null, lastDecision: undefined });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a computer card in the inbox', () => {
  it('reads "Computer Figma · click" in the queue and shows the card, without ⇧A', async () => {
    await mountAtCard();
    expect(row().textContent).toContain('Computer');
    expect(row().textContent).toContain('Figma · click');
    const card = within(screen.getByTestId('inbox-detail')).getByRole('group', { name: 'Let Claude click in Figma?' });
    expect(within(card).getByTestId('computer-card-allow').textContent).toContain('Allow clicking');
    expect(within(card).getByTestId('computer-card-click-blocked').textContent).toContain('Grant Accessibility to the helper');
    expect(screen.getByTestId('inbox-legend').textContent).not.toContain('allow for this session');
    expect(screen.getByTestId('inbox-legend').textContent).not.toContain('always');
  });

  it('a allows the level the radio shows — one grant, never a plain allow', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mountAtCard();
    press('a');
    await sleep(0);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith(CONV, 'computer-figma', { behavior: 'allow', updatedPermissions: [FIGMA_CLICK] });
  });

  it('d denies', async () => {
    const respond = vi.spyOn(api.conversations, 'respondPermission').mockResolvedValue(undefined);
    await mountAtCard();
    press('d');
    await sleep(0);
    expect(respond).toHaveBeenCalledWith(CONV, 'computer-figma', { behavior: 'deny', message: 'The user denied this tool use.' });
  });

  it('a computer request has no "always allow" anywhere', () => {
    const r = useSessionStore.getState().sessions[CONV]?.live?.pendingPermissions[0]
      ?? { requestId: 'x', toolName: 'mcp__muxcode-computer__request_access', toolUseId: 't', input: {}, suggestions: [FIGMA_SEE],
        computer: { app: { bundleId: 'com.figma.Desktop', teamId: 'EXAMPLETM1', name: 'Figma' }, asked: 'click' as const, options: ['see' as const], reason: '', warnings: [] } };
    expect(alwaysAllowLabel(r)).toBeUndefined();
    expect(alwaysAllowDecision(r)).toBeUndefined();
  });
});
