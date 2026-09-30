// The session-window glyphs (DESIGN §6.20): lucide's `app-window` language, 24 grid, 2 px stroke. `AppWindowArrow` is a window with its
// top-right corner open and an arrow leaving through it (open in a new window); `AppWindowArrowIn` is the same window with the arrow
// coming back in (move back to the main window). Drawn for the owner's chosen samples (designs/exports/popout, direction B).

import { createLucideIcon } from 'lucide-react';

export const AppWindowArrow = createLucideIcon('app-window-arrow', [
  ['path', { d: 'M11 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6', key: 'frame' }],
  ['path', { d: 'M3 9h6', key: 'bar' }],
  ['path', { d: 'M15 3h6v6', key: 'head' }],
  ['path', { d: 'm21 3-9 9', key: 'shaft' }],
]);

export const AppWindowArrowIn = createLucideIcon('app-window-arrow-in', [
  ['path', { d: 'M11 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6', key: 'frame' }],
  ['path', { d: 'M3 9h6', key: 'bar' }],
  ['path', { d: 'M12 6v6h6', key: 'head' }],
  ['path', { d: 'm21 3-9 9', key: 'shaft' }],
]);
