// Window frames, persisted in <userData>/window-state.json (docs/ARCHITECTURE.md §5.10). Pure helpers, no electron import.
// The main window's frame sits at the top level, as it always has. Beside it, `sessions` keeps one record per session window: where that
// session's own window last was, so the next time it is popped out it opens there (§5.10 session windows); `projects` does the same for
// project windows. A record only ever places a window the owner asked for; nothing here reopens a window at launch, and after a relaunch
// every session and every project is in the main window.
// Each kind of window saves only its own part (withMainFrame, withSessionRecord, withProjectRecord), so a session or project window never
// overwrites main's frame and main's save never drops their records.

export interface Rect { x: number; y: number; width: number; height: number }
export interface Size { width: number; height: number }
/** A session window's last frame: its normal (unzoomed) bounds, whether it was zoomed, and when it was saved (epoch ms). */
export interface SessionWindowRecord { conversationId: string; bounds: Rect; maximized?: true; at: number }
/** A project window's last frame (as a session window's). */
export interface ProjectWindowRecord { projectId: string; bounds: Rect; maximized?: true; at: number }
export interface WindowStateFile {
  version: 1; bounds?: Rect; maximized?: boolean; fullScreen?: boolean; sessions?: SessionWindowRecord[]; projects?: ProjectWindowRecord[];
}
/** The main window's part of the file. */
export interface MainWindowFrame { bounds: Rect; maximized?: boolean; fullScreen?: boolean }

export const DEFAULT_WINDOW_SIZE = { width: 1360, height: 860 } as const;
/** R2: sidebar min 200 + right panel min 280 + main min 520 + two 1 px handles = 1002. */
export const MIN_WINDOW_SIZE = { width: 1002, height: 640 } as const;
/** A session window's first size, before it has a record of its own or another session window's to go by (DESIGN §6.20). */
export const DEFAULT_SESSION_WINDOW_SIZE = { width: 1100, height: 760 } as const;
/**
 * DESIGN §6.20: a session window has no sidebar, and its right panel hides below 931 CSS px, so its floor is the main column (520) and
 * its margins: two of them tile side by side on a 13-inch display.
 */
export const MIN_SESSION_WINDOW_SIZE = { width: 560, height: 480 } as const;
/** The newest this many session window records are kept. */
export const SESSION_WINDOW_RECORDS_MAX = 24;
/** A project window's first size, before it has a record of its own or another project window's to go by (DESIGN §6.21). */
export const DEFAULT_PROJECT_WINDOW_SIZE = { width: 1280, height: 820 } as const;
/**
 * A project window has the sidebar back (DESIGN §6.21), so its floor is the sidebar's minimum (200), its handle and the main column (520),
 * with a little margin; its right panel hides first, at the main window's width (1180), and the sidebar can still be closed below that.
 */
export const MIN_PROJECT_WINDOW_SIZE = { width: 760, height: 520 } as const;
/** The newest this many project window records are kept. */
export const PROJECT_WINDOW_RECORDS_MAX = 24;
/** A restored window must show at least this much of its title bar on some display, or it opens at the default position. */
const MIN_VISIBLE = { width: 120, height: 40 } as const;
const CONVERSATION_ID_MAX_CHARS = 256;
const PROJECT_ID_MAX_CHARS = 256;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const copyRect = (r: Rect): Rect => ({ x: r.x, y: r.y, width: r.width, height: r.height });

export function isRect(v: unknown): v is Rect {
  const r = v as Partial<Rect> | null;
  return !!r && typeof r === 'object' && finite(r.x) && finite(r.y) && finite(r.width) && finite(r.height) && r.width > 0 && r.height > 0;
}

function sessionRecord(v: unknown): SessionWindowRecord | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.conversationId !== 'string' || !r.conversationId || r.conversationId.length > CONVERSATION_ID_MAX_CHARS) return undefined;
  if (!isRect(r.bounds) || !finite(r.at)) return undefined;
  return { conversationId: r.conversationId, bounds: copyRect(r.bounds), ...(r.maximized === true ? { maximized: true as const } : {}), at: r.at };
}

function projectRecord(v: unknown): ProjectWindowRecord | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const r = v as Record<string, unknown>;
  if (typeof r.projectId !== 'string' || !r.projectId || r.projectId.length > PROJECT_ID_MAX_CHARS) return undefined;
  if (!isRect(r.bounds) || !finite(r.at)) return undefined;
  return { projectId: r.projectId, bounds: copyRect(r.bounds), ...(r.maximized === true ? { maximized: true as const } : {}), at: r.at };
}

/** One record per project, the newest first, at most PROJECT_WINDOW_RECORDS_MAX. */
function newestProjectRecords(records: ProjectWindowRecord[]): ProjectWindowRecord[] {
  const byId = new Map<string, ProjectWindowRecord>();
  for (const r of records) {
    const seen = byId.get(r.projectId);
    if (!seen || r.at > seen.at) byId.set(r.projectId, r);
  }
  return [...byId.values()].sort((a, b) => b.at - a.at).slice(0, PROJECT_WINDOW_RECORDS_MAX);
}

/** One record per session, the newest first, at most SESSION_WINDOW_RECORDS_MAX. */
function newestRecords(records: SessionWindowRecord[]): SessionWindowRecord[] {
  const byId = new Map<string, SessionWindowRecord>();
  for (const r of records) {
    const seen = byId.get(r.conversationId);
    if (!seen || r.at > seen.at) byId.set(r.conversationId, r);
  }
  return [...byId.values()].sort((a, b) => b.at - a.at).slice(0, SESSION_WINDOW_RECORDS_MAX);
}

export function migrateWindowState(raw: unknown): WindowStateFile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: WindowStateFile = { version: 1 };
  if (isRect(r.bounds)) out.bounds = copyRect(r.bounds);
  if (r.maximized === true) out.maximized = true;
  if (r.fullScreen === true) out.fullScreen = true;
  if (Array.isArray(r.sessions)) {
    const sessions = newestRecords(r.sessions.map(sessionRecord).filter((x): x is SessionWindowRecord => !!x));
    if (sessions.length) out.sessions = sessions;
  }
  if (Array.isArray(r.projects)) {
    const projects = newestProjectRecords(r.projects.map(projectRecord).filter((x): x is ProjectWindowRecord => !!x));
    if (projects.length) out.projects = projects;
  }
  return out;
}

/** The file with the main window's frame replaced, and everything else (the session and project records) kept. */
export function withMainFrame(file: WindowStateFile, frame: MainWindowFrame): WindowStateFile {
  const { bounds: _b, maximized: _m, fullScreen: _f, ...rest } = file;
  void _b; void _m; void _f;
  return { ...rest, version: 1, bounds: copyRect(frame.bounds), ...(frame.maximized ? { maximized: true } : {}), ...(frame.fullScreen ? { fullScreen: true } : {}) };
}

/** The file with one session window's record replaced (the newest first, capped), and the main window's frame untouched. */
export function withSessionRecord(file: WindowStateFile, record: SessionWindowRecord): WindowStateFile {
  const fresh = sessionRecord(record);
  if (!fresh) return file;
  const others = (file.sessions ?? []).filter((r) => r.conversationId !== fresh.conversationId);
  return { ...file, sessions: newestRecords([fresh, ...others]) };
}

export function sessionWindowRecord(file: WindowStateFile, conversationId: string): SessionWindowRecord | undefined {
  return file.sessions?.find((r) => r.conversationId === conversationId);
}

/** The file with one project window's record replaced (the newest first, capped), and everything else untouched. */
export function withProjectRecord(file: WindowStateFile, record: ProjectWindowRecord): WindowStateFile {
  const fresh = projectRecord(record);
  if (!fresh) return file;
  const others = (file.projects ?? []).filter((r) => r.projectId !== fresh.projectId);
  return { ...file, projects: newestProjectRecords([fresh, ...others]) };
}

export function projectWindowRecord(file: WindowStateFile, projectId: string): ProjectWindowRecord | undefined {
  return file.projects?.find((r) => r.projectId === projectId);
}

/** The size of the project window saved last: what a project with no record of its own opens at. */
export function lastProjectWindowSize(file: WindowStateFile): Size | undefined {
  const newest = file.projects?.reduce<ProjectWindowRecord | undefined>((a, r) => (!a || r.at > a.at ? r : a), undefined);
  return newest ? { width: newest.bounds.width, height: newest.bounds.height } : undefined;
}

/** The size of the session window saved last: what a session with no record of its own opens at. */
export function lastSessionWindowSize(file: WindowStateFile): Size | undefined {
  const newest = file.sessions?.reduce<SessionWindowRecord | undefined>((a, r) => (!a || r.at > a.at ? r : a), undefined);
  return newest ? { width: newest.bounds.width, height: newest.bounds.height } : undefined;
}

/**
 * Bounds to open a window with: the saved bounds, at least `min` and at most the display holding them, when its title bar is visible on
 * one of `workAreas` (a display may have been disconnected since). Otherwise only the saved size (centred by Electron). With nothing
 * saved, `fallback`. The main window's minimum and default unless told otherwise.
 */
export function restoreBounds(
  saved: Rect | undefined, workAreas: Rect[], o: { min?: Size; fallback?: Size } = {},
): Partial<Rect> & { width: number; height: number } {
  const min = o.min ?? MIN_WINDOW_SIZE;
  if (!saved) return { width: (o.fallback ?? DEFAULT_WINDOW_SIZE).width, height: (o.fallback ?? DEFAULT_WINDOW_SIZE).height };
  const titleBar: Rect = { x: saved.x, y: saved.y, width: saved.width, height: Math.min(saved.height, MIN_VISIBLE.height) };
  const area = workAreas.find((a) => overlap(titleBar, a).width >= Math.min(MIN_VISIBLE.width, saved.width) && overlap(titleBar, a).height >= Math.min(MIN_VISIBLE.height, titleBar.height));
  const clampSize = (w: number, h: number, a?: Rect) => ({
    width: Math.round(Math.max(min.width, a ? Math.min(w, a.width) : w)),
    height: Math.round(Math.max(min.height, a ? Math.min(h, a.height) : h)),
  });
  if (!area) return clampSize(saved.width, saved.height, workAreas[0]);
  return { x: Math.round(saved.x), y: Math.round(saved.y), ...clampSize(saved.width, saved.height, area) };
}

function overlap(a: Rect, b: Rect): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
  };
}
