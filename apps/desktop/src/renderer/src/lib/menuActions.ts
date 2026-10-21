// Native application menu → renderer actions (ARCHITECTURE §5.10, src/main/menu.ts). Main sends one `menu` MuxEvent per click or
// accelerator; items that mirror a keyboard shortcut run the same path as the key (runShortcut: view overrides, sign-in pause,
// default action), so the menu and the keydown registry never both act on one key press (the registry skips MENU_OWNED_SHORTCUTS).

import type { MenuAction, MuxEvent } from '@shared/ipc';
import { pickAndAddProject } from '../components/home/projectActions';
import { useAppStore } from '../state/appStore';
import { useEditorStore } from '../state/editorStore';
import { useSessionStore } from '../state/sessionStore';
import { useUiStore } from '../state/uiStore';
import { liveConversationId } from '../state/windowsStore';
import { activeBrowserSurface } from './browserSurfaces';
import { ownSessionGone } from './sessionGone';
import { showMainWindow } from './sessionWindows';
import { runShortcut, type ShortcutId } from './shortcuts';
import { projectWindowId, sessionWindowId } from './windowMode';

/** Menu actions that are exactly a registry shortcut. */
export const MENU_SHORTCUT: Readonly<Partial<Record<MenuAction, ShortcutId>>> = {
  settings: 'settings',
  newSession: 'newSession',
  newProject: 'newWorkspace',
  toggleRightPanel: 'rightPanel',
  toggleTerminal: 'terminal',
  missionControl: 'mission',
  commandPalette: 'palette',
  switchAccount: 'switcher',
  zoomIn: 'zoomIn',
  zoomOut: 'zoomOut',
  zoomReset: 'zoomReset',
  // Display-only in the menu (MENU_DISPLAY_ONLY): the page owns ⌘⇧O, and the menu item runs the same action (DESIGN §6.20).
  toggleSessionWindow: 'sessionWindow',
};

/**
 * The conversation on screen (session or handoff route), if any, and only when this window holds it (never a popped session's card). None
 * in a session window whose session is gone (DESIGN §6.20 "Gone"): Interrupt and Rename do nothing there, and Close Tab closes the window
 * (asking about its unsaved edits), since the gone card hides the Files tab whose file it would close.
 */
function routeConversation(): string | undefined {
  if (ownSessionGone()) return undefined;
  return liveConversationId(useUiStore.getState().route);
}

export function runMenuAction(action: MenuAction): void {
  const shortcut = MENU_SHORTCUT[action];
  if (shortcut) {
    runShortcut(shortcut);
    return;
  }
  const ui = useUiStore.getState();
  // Like the shortcuts: nothing opens or navigates underneath a sign-in in progress.
  if (ui.signIn) return;
  const sessionWindow = sessionWindowId() !== undefined;
  switch (action) {
    case 'addProject':
      // A session or project window hands it to the main window (main's menu routing does too, §5.10): projects are added there.
      if (sessionWindow || projectWindowId() !== undefined) void showMainWindow({ action });
      else if (ui.route.name !== 'onboarding') void pickAndAddProject();
      return;
    case 'toggleSidebar':
      if (!sessionWindow) ui.toggleSidebar();   // a session window has no sidebar
      return;
    case 'toggleTheme':
      void useAppStore.getState().toggleTheme();
      return;
    case 'interruptSession': {
      const id = routeConversation();
      if (id) void useSessionStore.getState().interrupt(id);
      return;
    }
    case 'closeTab': {
      // With the keyboard in an in-app browser (§5.19a), ⌘W closes its viewed tab — never the window. The browser handles the key itself
      // and prevents it, which normally keeps the menu from firing at all; this is the backstop for when it fires anyway (or Close Tab
      // is clicked in the menu), deduplicated so one press never closes two tabs.
      const surface = activeBrowserSurface();
      if (surface) {
        if (!surface.ranRecently('closeTab', 500)) surface.run('closeTab');
        return;
      }
      // The Files tab's open file closes (asking first when it has unsaved edits); anywhere else ⌘W closes the window, as before.
      const route = ui.route;
      const live = routeConversation();
      const cwd = route.name === 'session' && route.tab === 'files' && live ? useSessionStore.getState().sessions[live]?.conversation?.cwd : undefined;
      const active = cwd ? useEditorStore.getState().byCwd[cwd]?.active : undefined;
      if (cwd && active) useEditorStore.getState().requestClose(cwd, active);
      else window.close();
      return;
    }
    case 'renameSession': {
      const route = ui.route;
      // The header shows on every tab; a popped session's card in the main window has none (its own window renames it).
      if (route.name === 'session' && routeConversation() === route.conversationId) ui.requestRename(route.conversationId);
      return;
    }
    default:
      return;
  }
}

/** Subscribes to `menu` events on a bridge's event stream. Returns an unsubscribe function. */
export function connectMenuActions(onEvent: (cb: (e: MuxEvent) => void) => () => void): () => void {
  return onEvent((e) => {
    if (e.type !== 'menu') return;
    try {
      runMenuAction(e.action);
    } catch (err) {
      console.error('[menu] action failed', e.action, err);
    }
  });
}
