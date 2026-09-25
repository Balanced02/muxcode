// @vitest-environment jsdom
// The Office view's close-up keys and focus (DESIGN §6.1 "Agents view styles", Night shift): Left / Right step between desks, but
// only from the stage itself — React bubbles key events through portals, and an arrow pressed inside the portaled "Stop agent?"
// confirmation used to switch desks under it, re-pointing its Stop at the next agent. Stepping with "Next desk" keeps focus on it
// (it used to jump to "← Office", so a second Enter left the close-up), and the confirmation belongs to the agent it was opened
// for. The WebGL canvas, the scene and the asset loader are stubbed: this is the DOM around them. Placeholder data only (Harbor).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BackgroundTask } from '@shared/transcript/background';
import { buildAgentsView, type AgentsScope } from '../../../../../src/renderer/src/components/session/agents/agentsViewModel';
import OfficeView from '../../../../../src/renderer/src/components/session/agents/office/OfficeView';
import { installDomShims } from '../fixtures';
import { NOW } from './fixtures';

vi.mock('@react-three/fiber', () => ({ Canvas: () => null }));
vi.mock('../../../../../src/renderer/src/components/session/agents/office/scene/OfficeScene', () => ({ OfficeScene: () => null }));
vi.mock('../../../../../src/renderer/src/components/session/agents/office/scene/loadOfficeAssets', async () => {
  const manifest = (await import('../../../../../src/renderer/src/components/session/agents/office/assets/manifest.json')).default;
  const assets = { manifest };
  return {
    manifest,
    OFFICE_ASSET_COUNT: 8,
    loadOfficeAssets: () => ({ promise: Promise.resolve(assets), stop: () => undefined }),
    releaseGpuCopies: () => undefined,
  };
});

beforeAll(installDomShims);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Three standalone sub-agents running in a live chat session: each has its own Stop. */
const agent = (id: string, title: string, startedAt: number): BackgroundTask => ({
  id, kind: 'agent', status: 'running', background: true, source: 'live', title, startedAt,
});
const TASKS = [agent('agent-tide', 'Tide table import', NOW - 90_000), agent('agent-dues', 'Harbour dues', NOW - 60_000), agent('agent-pilot', 'Pilot roster', NOW - 30_000)];

function scopeOf(tasks: BackgroundTask[] = TASKS): AgentsScope {
  const scope = buildAgentsView({ tasks, now: NOW }).scope;
  if (!scope) throw new Error('no scope');
  return scope;
}

function renderOffice(openKey: string | undefined) {
  const scope = scopeOf();
  const opened: (string | undefined)[] = [];
  const onStopAgent = vi.fn(async () => undefined);
  function Harness() {
    const [key, setKey] = useState(openKey);
    return (
      <OfficeView
        conversationId="conv-office"
        scope={scope}
        now={NOW}
        motion="still"
        openKey={key}
        onOpen={(k) => {
          opened.push(k);
          setKey(k);
        }}
        onOpenInGraph={() => undefined}
        onOpenTranscript={() => undefined}
        onStopAgent={onStopAgent}
      />
    );
  }
  const r = render(<Harness />);
  return { ...r, scope, opened, onStopAgent };
}

const closeup = () => screen.findByTestId('office-closeup');
const toolbar = () => screen.getByRole('group', { name: /^Close-up: / });

describe('OfficeView close-up', () => {
  it('opened from a tag, takes focus to "← Office"; Esc returns it to the tag', async () => {
    renderOffice(undefined);
    const tags = await screen.findByRole('list', { name: 'Agents at their desks' });
    const tag = within(tags).getByRole('button', { name: /^Tide table import, / });
    fireEvent.click(tag);
    await closeup();
    expect(document.activeElement).toBe(within(toolbar()).getByRole('button', { name: /Office/ }));
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(screen.queryByTestId('office-closeup')).toBeNull();
    expect(document.activeElement).toBe(within(screen.getByRole('list', { name: 'Agents at their desks' })).getByRole('button', { name: /^Tide table import, / }));
  });

  it('steps between desks with the arrow keys pressed on the stage', async () => {
    const { opened } = renderOffice('agent-tide');
    await closeup();
    fireEvent.keyDown(within(toolbar()).getByRole('button', { name: /Office/ }), { key: 'ArrowRight' });
    expect(opened).toEqual(['agent-dues']);
    expect((await closeup()).getAttribute('data-node-key')).toBe('agent-dues');
  });

  it('keeps an arrow pressed inside the "Stop agent?" confirmation from switching desks under it', async () => {
    const { opened, onStopAgent } = renderOffice('agent-tide');
    await closeup();
    fireEvent.click(within(toolbar()).getByRole('button', { name: /Stop agent/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop agent?' });
    // The dialog is portaled out of the stage's DOM, but React still bubbles its key events to the stage.
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    fireEvent.keyDown(cancel, { key: 'ArrowRight' });
    fireEvent.keyDown(cancel, { key: 'ArrowLeft' });
    expect(opened).toEqual([]);
    expect(screen.getByTestId('office-closeup').getAttribute('data-node-key')).toBe('agent-tide');
    expect(dialog.textContent).toContain('Tide table import');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
    });
    expect(onStopAgent).toHaveBeenCalledWith('agent-tide');
  });

  it('keeps focus on "Next desk" as it steps, so a second press steps again instead of leaving', async () => {
    const { opened } = renderOffice('agent-tide');
    await closeup();
    const next = within(toolbar()).getByRole('button', { name: 'Next desk' });
    act(() => next.focus());
    fireEvent.click(next);
    expect(opened).toEqual(['agent-dues']);
    expect(document.activeElement).toBe(within(toolbar()).getByRole('button', { name: 'Next desk' }));
    // At the last desk "Next desk" is disabled: focus goes to "← Office" rather than staying on a dead control.
    fireEvent.click(within(toolbar()).getByRole('button', { name: 'Next desk' }));
    expect(opened).toEqual(['agent-dues', 'agent-pilot']);
    expect(within(toolbar()).getByRole('button', { name: 'Next desk' }).hasAttribute('disabled')).toBe(true);
    expect(document.activeElement).toBe(within(toolbar()).getByRole('button', { name: /Office/ }));
  });

  it('does not carry an open "Stop agent?" over to the next agent', async () => {
    renderOffice('agent-tide');
    await closeup();
    fireEvent.click(within(toolbar()).getByRole('button', { name: /Stop agent/ }));
    await screen.findByRole('dialog', { name: 'Stop agent?' });
    // Stepping from outside the dialog (the stage's own arrow handling is covered above): the view moves on, the question does not.
    fireEvent.keyDown(screen.getByTestId('office-closeup-activity'), { key: 'ArrowRight' });
    expect(screen.getByTestId('office-closeup').getAttribute('data-node-key')).toBe('agent-dues');
    expect(screen.queryByRole('dialog', { name: 'Stop agent?' })).toBeNull();
  });
});
