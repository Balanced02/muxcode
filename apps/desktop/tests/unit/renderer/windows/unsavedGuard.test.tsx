// @vitest-environment jsdom
// The unsaved-edits question a closing window asks (components/editor/UnsavedChangesGuard, ARCHITECTURE §6 Files tab, DESIGN §6.20
// Move back): Save All and Don't Save close the window, which lets a Move back that asked for the close go on (main comes forward at
// the session); Cancel, or the dialog dismissed, tells main (windows.keepOpen), which calls that Move back off. Against the mock backend;
// placeholder data only.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnsavedChangesGuard } from '../../../../src/renderer/src/components/editor/UnsavedChangesGuard';
import { TooltipProvider } from '../../../../src/renderer/src/components/ui/Tooltip';
import { api } from '../../../../src/renderer/src/lib/api';
import { useEditorStore } from '../../../../src/renderer/src/state/editorStore';
import { installDomShims } from '../session/fixtures';

const initialEditor = useEditorStore.getState();

beforeAll(() => installDomShims());
beforeEach(() => {
  useEditorStore.setState({
    dirtyTabs: () => [{ cwd: '/Users/alex/Projects/harbor', path: 'src/schedules/repeat.ts' }],
    saveAll: async () => true,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useEditorStore.setState(initialEditor, true);
});

/** The window is asked to close (the red button, or main closing it for a Move back): its beforeunload, refused. */
function askToClose(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  act(() => void window.dispatchEvent(e));
  return e.defaultPrevented;
}

function renderGuard() {
  return render(<TooltipProvider><UnsavedChangesGuard /></TooltipProvider>);
}

describe('the unsaved-edits question and a Move back waiting on it', () => {
  it('Cancel keeps the window and tells main to call a Move back off; nothing closes', () => {
    const keepOpen = vi.spyOn(api.windows, 'keepOpen');
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    renderGuard();
    expect(askToClose()).toBe(true);
    expect(screen.getByText('Save your changes before closing?')).toBeTruthy();
    fireEvent.click(screen.getByTestId('unsaved-cancel'));
    expect(keepOpen).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it('the dialog dismissed (Esc) is a Cancel too', () => {
    const keepOpen = vi.spyOn(api.windows, 'keepOpen');
    renderGuard();
    askToClose();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' });
    expect(keepOpen).toHaveBeenCalledTimes(1);
  });

  it("Save All and Don't Save close the window and leave a Move back standing (main comes forward)", async () => {
    const keepOpen = vi.spyOn(api.windows, 'keepOpen');
    const close = vi.spyOn(window, 'close').mockImplementation(() => {});
    renderGuard();
    askToClose();
    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-save-all')));
    expect(close).toHaveBeenCalledTimes(1);
    cleanup();
    renderGuard();
    askToClose();
    fireEvent.click(screen.getByTestId('unsaved-discard'));
    expect(close).toHaveBeenCalledTimes(2);
    expect(keepOpen).not.toHaveBeenCalled();
  });
});
