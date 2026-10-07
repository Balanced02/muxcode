// @vitest-environment jsdom
// The Inbox session bar's Interrupt (DESIGN §6.8 Inbox): enabled while a turn runs or waits on a card, greyed while the process is still
// starting — main's interrupt has no turn to stop then (§5.8), as the palette's and Session › Interrupt say. Placeholder data only.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InboxItem } from '@shared/inbox/model';
import type { LiveSessionState } from '@shared/models';
import { SessionBar } from '../../../../src/renderer/src/components/mission/inbox/SessionBar';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';

afterEach(cleanup);

const item = (phase: LiveSessionState['phase']): InboxItem => ({
  conversationId: 'conv-carer-home', section: 'running', kind: 'running', waiting: 0, summary: {} as InboxItem['summary'],
  live: { conversationId: 'conv-carer-home', phase, mode: 'chat', accountId: 'acc-work', permissionMode: 'default', pendingPermissions: [] },
}) as InboxItem;

function bar(phase: LiveSessionState['phase']) {
  cleanup();
  render(<TooltipProvider><SessionBar item={item(phase)} onInterrupt={vi.fn()} onStop={vi.fn()} onContinue={vi.fn()} onArchive={vi.fn()} /></TooltipProvider>);
  return { interrupt: screen.getByTestId('inbox-interrupt') as HTMLButtonElement, stop: screen.getByTestId('inbox-stop') as HTMLButtonElement };
}

describe('SessionBar', () => {
  it('Interrupt follows a turn: running and requires_action, not starting or idle; Stop follows the process', () => {
    expect(bar('running').interrupt.disabled).toBe(false);
    expect(bar('requires_action').interrupt.disabled).toBe(false);
    const starting = bar('starting');
    expect(starting.interrupt.disabled).toBe(true);
    expect(starting.stop.disabled).toBe(false);   // Stop ends the process, starting or not
    expect(bar('idle').interrupt.disabled).toBe(true);
  });
});
