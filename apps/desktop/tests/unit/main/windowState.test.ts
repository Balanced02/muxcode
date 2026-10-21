// Window frame persistence helpers (ARCHITECTURE §5.10): the main window's frame, and one record per session window beside it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SESSION_WINDOW_SIZE, DEFAULT_WINDOW_SIZE, lastProjectWindowSize, lastSessionWindowSize, MIN_SESSION_WINDOW_SIZE, MIN_WINDOW_SIZE,
  migrateWindowState, PROJECT_WINDOW_RECORDS_MAX, projectWindowRecord, restoreBounds, SESSION_WINDOW_RECORDS_MAX, sessionWindowRecord,
  withMainFrame, withProjectRecord, withSessionRecord, type ProjectWindowRecord, type SessionWindowRecord, type WindowStateFile,
} from '../../../src/main/windowState';

const display = { x: 0, y: 0, width: 1728, height: 1079 };
const external = { x: 1728, y: -200, width: 2560, height: 1415 };
const record = (conversationId: string, at: number, over: Partial<SessionWindowRecord> = {}): SessionWindowRecord =>
  ({ conversationId, bounds: { x: 100 + at, y: 80, width: 1100, height: 760 }, at, ...over });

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

  it('restores a session window against its own minimum and default (DESIGN §6.20)', () => {
    const o = { min: MIN_SESSION_WINDOW_SIZE, fallback: DEFAULT_SESSION_WINDOW_SIZE };
    expect(MIN_SESSION_WINDOW_SIZE).toEqual({ width: 560, height: 480 });
    expect(DEFAULT_SESSION_WINDOW_SIZE).toEqual({ width: 1100, height: 760 });
    expect(restoreBounds(undefined, [display], o)).toEqual(DEFAULT_SESSION_WINDOW_SIZE);
    // Half a 13-inch display is below the main window's floor and above a session window's: it keeps its size.
    expect(restoreBounds({ x: 864, y: 0, width: 864, height: 1079 }, [display], o)).toEqual({ x: 864, y: 0, width: 864, height: 1079 });
    expect(restoreBounds({ x: 10, y: 10, width: 300, height: 200 }, [display], o)).toEqual({ x: 10, y: 10, ...MIN_SESSION_WINDOW_SIZE });
  });
});

describe('session window records', () => {
  it('keep the valid ones through a load: one per session, the newest first, at most 24', () => {
    const many = Array.from({ length: 30 }, (_, i) => record(`conv-${i}`, i));
    const raw = {
      version: 1, bounds: { x: 10, y: 20, width: 1200, height: 800 },
      sessions: [
        ...many, record('conv-3', 500, { maximized: true }),
        { conversationId: '', bounds: { x: 0, y: 0, width: 800, height: 600 }, at: 1 }, { conversationId: 'conv-x', bounds: { x: 0, y: 0, width: 0, height: 600 }, at: 1 },
        { conversationId: 'conv-y', bounds: { x: 0, y: 0, width: 800, height: 600 } }, { conversationId: 'x'.repeat(300), bounds: { x: 0, y: 0, width: 800, height: 600 }, at: 1 },
        'junk', null, { ...record('conv-z', 2), maximized: 'yes', hash: '#/s/conv-z/git', open: true, extra: 1 },
      ],
    };
    const file = migrateWindowState(raw);
    expect(file.bounds).toEqual({ x: 10, y: 20, width: 1200, height: 800 });
    expect(file.sessions).toHaveLength(SESSION_WINDOW_RECORDS_MAX);
    expect(file.sessions![0]).toEqual(record('conv-3', 500, { maximized: true }));
    expect(file.sessions!.map((r) => r.at)).toEqual([...file.sessions!.map((r) => r.at)].sort((a, b) => b - a));
    expect(new Set(file.sessions!.map((r) => r.conversationId)).size).toBe(SESSION_WINDOW_RECORDS_MAX);
    expect(file.sessions!.some((r) => ['', 'conv-x', 'conv-y'].includes(r.conversationId) || r.conversationId.length > 256)).toBe(false);
    // A kept record has exactly the known fields: nothing that would reopen it at launch survives a load.
    const z = migrateWindowState({ sessions: [{ ...record('conv-z', 2), maximized: 'yes', hash: '#/s/conv-z/git', open: true }] });
    expect(z.sessions).toEqual([record('conv-z', 2)]);
    // They survive a round trip through the JSON file.
    expect(migrateWindowState(JSON.parse(JSON.stringify(file)))).toEqual(file);
    // Two records of one session: the newer wins.
    expect(migrateWindowState({ sessions: [record('conv-1', 9), record('conv-1', 5), record('conv-2', 7)] }).sessions)
      .toEqual([record('conv-1', 9), record('conv-2', 7)]);
  });

  it("a session window's save never touches the main window's frame", () => {
    const file: WindowStateFile = { version: 1, bounds: { x: 10, y: 20, width: 1200, height: 800 }, maximized: true, fullScreen: true };
    const next = withSessionRecord(file, record('conv-1', 5));
    expect(next).toEqual({ ...file, sessions: [record('conv-1', 5)] });
    const again = withSessionRecord(next, record('conv-1', 9, { bounds: { x: 0, y: 0, width: 700, height: 500 } }));
    expect(again.sessions).toEqual([record('conv-1', 9, { bounds: { x: 0, y: 0, width: 700, height: 500 } })]);
    expect({ bounds: again.bounds, maximized: again.maximized, fullScreen: again.fullScreen }).toEqual({ bounds: file.bounds, maximized: true, fullScreen: true });
    // Junk is not recorded, and the cap holds.
    expect(withSessionRecord(file, { conversationId: '', bounds: { x: 0, y: 0, width: 1, height: 1 }, at: 1 })).toBe(file);
    let full: WindowStateFile = { version: 1 };
    for (let i = 0; i < 40; i++) full = withSessionRecord(full, record(`conv-${i}`, i));
    expect(full.sessions).toHaveLength(SESSION_WINDOW_RECORDS_MAX);
    expect(full.sessions![0]!.conversationId).toBe('conv-39');
  });

  it("the main window's save never drops the session records", () => {
    const file: WindowStateFile = { version: 1, bounds: { x: 1, y: 1, width: 1100, height: 700 }, maximized: true, sessions: [record('conv-1', 5)] };
    const next = withMainFrame(file, { bounds: { x: 40, y: 50, width: 1300, height: 820 }, fullScreen: true });
    expect(next).toEqual({ version: 1, bounds: { x: 40, y: 50, width: 1300, height: 820 }, fullScreen: true, sessions: [record('conv-1', 5)] });
    expect(withMainFrame({ version: 1 }, { bounds: { x: 0, y: 0, width: 1360, height: 860 } })).toEqual({ version: 1, bounds: { x: 0, y: 0, width: 1360, height: 860 } });
  });

  it('index.ts writes the file only through the helpers that keep the other kind of window’s part', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../../src/main/index.ts'), 'utf8');
    expect(source).not.toMatch(/windowState\??\.set\(/);
    const updates = [...source.matchAll(/windowState\??\.update\(([^\n]*)/g)].map((m) => m[1]!);
    expect(updates.length).toBeGreaterThan(0);
    for (const u of updates) expect(u).toMatch(/\b(withMainFrame|withSessionRecord|withProjectRecord)\(/);
  });

  it("finds a session's record, and the size a session with none opens at", () => {
    const file = migrateWindowState({ sessions: [record('conv-1', 5), record('conv-2', 9, { bounds: { x: 0, y: 0, width: 900, height: 600 } })] });
    expect(sessionWindowRecord(file, 'conv-1')).toEqual(record('conv-1', 5));
    expect(sessionWindowRecord(file, 'conv-3')).toBeUndefined();
    expect(lastSessionWindowSize(file)).toEqual({ width: 900, height: 600 });
    expect(lastSessionWindowSize({ version: 1 })).toBeUndefined();
  });
});

describe('project window records', () => {
  const project = (projectId: string, at: number): ProjectWindowRecord => ({ projectId, bounds: { x: 200 + at, y: 90, width: 1280, height: 820 }, at });
  it('keeps one record per project, the newest first and capped, and never touches main’s frame or the session records', () => {
    let file: WindowStateFile = withMainFrame({ version: 1 }, { bounds: { x: 1, y: 2, width: 1400, height: 900 } });
    file = withSessionRecord(file, record('conv-1', 3));
    for (let i = 0; i < PROJECT_WINDOW_RECORDS_MAX + 3; i++) file = withProjectRecord(file, project(`proj-${i}`, i));
    file = withProjectRecord(file, project('proj-0', 999));
    expect(file.projects).toHaveLength(PROJECT_WINDOW_RECORDS_MAX);
    expect(file.projects?.[0]).toMatchObject({ projectId: 'proj-0', at: 999 });
    expect(file.bounds).toEqual({ x: 1, y: 2, width: 1400, height: 900 });
    expect(file.sessions).toHaveLength(1);
    expect(projectWindowRecord(file, 'proj-0')?.at).toBe(999);
    expect(lastProjectWindowSize(file)).toEqual({ width: 1280, height: 820 });
    expect(withMainFrame(file, { bounds: { x: 5, y: 5, width: 1100, height: 800 } }).projects).toEqual(file.projects);
  });

  it('migrates them leniently: a bad record is dropped, never fatal', () => {
    const file = migrateWindowState({ version: 1, projects: [project('proj-h', 2), { projectId: '', bounds: {}, at: 1 }, 'junk'] });
    expect(file.projects).toEqual([project('proj-h', 2)]);
  });
});
