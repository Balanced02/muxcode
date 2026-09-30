// The main window's title-bar pop-out button (DESIGN §6.20, direction B, sample png/b-1): on a session's route, left of the right-panel
// toggle, the window-with-an-arrow-leaving glyph. A click opens the session in a window of its own (the same path as the row's Open in
// New Window and ⌘⇧O: unsaved edits in its folder are saved first, and everything that goes with the session goes). While the session
// cannot move — its handoff is submitting or regenerating, or this is the Electron preview mock — the button stays, greyed, and its
// tooltip says why ("Wait for the handoff to finish"). It sits in the title bar's drag region, so it opts out of it (`no-drag`).

import { popOutBlocker, popOutSession } from '../../lib/sessionCarry';
import { shortcutGlyph } from '../../lib/shortcuts';
import { cn } from '../../lib/cn';
import { useHandoffStore } from '../../state/handoffStore';
import { Tooltip } from '../ui/Tooltip';
import { AppWindowArrow } from './windowIcons';

export function PopOutButton({ conversationId }: { conversationId: string }) {
  // Read for its re-render: the handoff's submit and regenerate states decide whether the session may move.
  useHandoffStore((s) => (s.draft?.conversationId === conversationId ? `${s.draft.submit}:${s.draft.regenerating}` : ''));
  const blocked = popOutBlocker(conversationId);
  return (
    <Tooltip
      content={blocked ?? 'Open in new window'}
      shortcut={blocked ? undefined : shortcutGlyph('sessionWindow')}
    >
      <button
        type="button"
        aria-label={blocked ? `Open in new window (${blocked})` : 'Open in new window'}
        aria-disabled={blocked ? true : undefined}
        onClick={() => {
          if (!blocked) void popOutSession(conversationId);
        }}
        className={cn(
          'no-drag inline-flex size-7 shrink-0 items-center justify-center rounded-control text-text-3 transition-colors duration-150 ease-out',
          blocked ? 'cursor-default opacity-40' : 'hover:bg-surface-3 hover:text-text',
        )}
        data-testid="titlebar-pop-out"
      >
        <AppWindowArrow size={15} strokeWidth={2} aria-hidden />
      </button>
    </Tooltip>
  );
}
