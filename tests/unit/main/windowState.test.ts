// Window bounds persistence helpers (ARCHITECTURE §5.10).
import { describe, expect, it } from 'vitest';
import { DEFAULT_WINDOW_SIZE, MIN_WINDOW_SIZE, migrateWindowState, restoreBounds } from '../../../src/main/windowState';

const display = { x: 0, y: 0, width: 1728, height: 1079 };
const external = { x: 1728, y: -200, width: 2560, height: 1415 };

describe('window state', () => {
  it('migrates tolerant of junk', () => {
    expect(migrateWindowState(null)).toEqual({ version: 1 });
    expect(migrateWindowState({ bounds: { x: 1, y: 2, width: 0, height: 5 }, maximized: 'yes' })).toEqual({ version: 1 });
    expect(migrateWindowState({ bounds: { x: 10, y: 20, width: 1200, height: 800 }, maximized: true, extra: 1 }))
      .toEqual({ version: 1, bounds: { x: 10, y: 20, width: 1200, height: 800 }, maximized: true });
  });

  it('restores saved bounds that are visible on a display', () => {
    expect(restoreBounds(undefined, [display])).toEqual(DEFAULT_WINDOW_SIZE);
    expect(restoreBounds({ x: 100, y: 60, width: 1300, height: 820 }, [display])).toEqual({ x: 100, y: 60, width: 1300, height: 820 });
    expect(restoreBounds({ x: 1900, y: 0, width: 1600, height: 1000 }, [display, external])).toEqual({ x: 1900, y: 0, width: 1600, height: 1000 });
  });

  it('keeps only the size when the display holding the window is gone, and never goes below the minimum', () => {
    expect(restoreBounds({ x: 3000, y: 100, width: 1600, height: 1000 }, [display])).toEqual({ width: 1600, height: 1000 });
    expect(restoreBounds({ x: 3000, y: 100, width: 4000, height: 3000 }, [display])).toEqual({ width: 1728, height: 1079 });
    expect(restoreBounds({ x: 10, y: 10, width: 500, height: 300 }, [display])).toEqual({ x: 10, y: 10, ...MIN_WINDOW_SIZE });
  });
});
