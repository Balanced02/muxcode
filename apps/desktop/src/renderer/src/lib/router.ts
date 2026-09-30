// Hash router (docs/ARCHITECTURE.md §6 route table). Pure parse/format helpers plus a tiny navigate() over location.hash.
// Query params live after '?' inside the hash (`#/home?mock=limited&theme=light`); a plain `?mock=` in location.search is read too.
// `mock` and `theme` are sticky: navigate() keeps them so a reload stays on the same scenario/theme.

import { SESSION_TABS, type SessionTab } from '@shared/sessionWindows';

// A session's tabs live in @shared, so main checks a session window's route against the same list (windows.popOut, §4).
export { SESSION_TABS, type SessionTab };

export type Route =
  | { name: 'onboarding' }
  | { name: 'home' }
  | { name: 'workspace'; projectId: string }
  | { name: 'session'; conversationId: string; tab: SessionTab }
  | { name: 'handoff'; conversationId: string; toAccountId: string }
  | { name: 'mission' }
  | { name: 'accounts' }
  | { name: 'routines'; tab?: RoutinesTab }
  | { name: 'settings'; section?: SettingsSection }
  | { name: 'computerSetup' }
  | { name: 'gallery' }
  | { name: 'notFound'; path: string };

export type RouteName = Route['name'];

/** The Routines page's second tab (§6): `#/routines` is the Routines tab, `#/routines/runs` the Runs tab. */
export type RoutinesTab = 'runs';

/**
 * A Settings section a route scrolls to: `#/settings/computer-control` (plan §6.3), `#/settings/storage` (a session window's "Open
 * Archived", DESIGN §6.20).
 */
export const SETTINGS_SECTIONS = ['computer-control', 'storage'] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
const isSettingsSection = (s: string | undefined): s is SettingsSection => !!s && (SETTINGS_SECTIONS as readonly string[]).includes(s);

/** Query params after '?'. Known keys are typed; anything else is kept as a string. */
export interface RouteQuery {
  /** Mock scenario (lib/api.ts): default | limited | near-limit | disconnected | empty | onboarding | running | plan | inbox. Forces the mock. */
  mock?: string;
  /** Theme override for screenshots: light | dark. */
  theme?: 'light' | 'dark';
  [key: string]: string | undefined;
}

export interface ParsedLocation {
  route: Route;
  query: RouteQuery;
}

/** Query keys navigate() carries over from the current location. */
export const STICKY_QUERY_KEYS = ['mock', 'theme'] as const;

const isTab = (s: string | undefined): s is SessionTab => !!s && (SESSION_TABS as readonly string[]).includes(s);

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function parseQuery(search: string): RouteQuery {
  const q: RouteQuery = {};
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  for (const [k, v] of params) {
    if (k === 'theme') {
      if (v === 'light' || v === 'dark') q.theme = v;
      continue;
    }
    q[k] = v;
  }
  return q;
}

export function formatQuery(query: RouteQuery | undefined): string {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') params.set(k, v);
  const s = params.toString();
  return s ? `?${s}` : '';
}

/** Parse a hash like `#/s/conv-1/git?mock=running`. An empty hash is `home`. */
export function parseHash(hash: string): ParsedLocation {
  let h = hash.startsWith('#') ? hash.slice(1) : hash;
  let search = '';
  const qi = h.indexOf('?');
  if (qi >= 0) {
    search = h.slice(qi);
    h = h.slice(0, qi);
  }
  const query = parseQuery(search);
  const parts = h.split('/').filter(Boolean).map(decode);
  return { route: matchParts(parts, h), query };
}

function matchParts(parts: string[], raw: string): Route {
  const [head, a, b, c, ...rest] = parts;
  switch (head) {
    case undefined:
    case 'home':
      return parts.length <= 1 ? { name: 'home' } : notFound(raw);
    case 'onboarding':
      return parts.length === 1 ? { name: 'onboarding' } : notFound(raw);
    case 'w':
      return a && parts.length === 2 ? { name: 'workspace', projectId: a } : notFound(raw);
    case 's': {
      if (!a) return notFound(raw);
      if (parts.length === 2) return { name: 'session', conversationId: a, tab: 'chat' };
      if (parts.length === 3 && isTab(b)) return { name: 'session', conversationId: a, tab: b };
      if (b === 'handoff' && c && rest.length === 0) return { name: 'handoff', conversationId: a, toAccountId: c };
      return notFound(raw);
    }
    case 'routines':
      if (parts.length === 1) return { name: 'routines' };
      return parts.length === 2 && a === 'runs' ? { name: 'routines', tab: 'runs' } : notFound(raw);
    case 'settings':
      if (parts.length === 1) return { name: 'settings' };
      return parts.length === 2 && isSettingsSection(a) ? { name: 'settings', section: a } : notFound(raw);
    case 'computer':
      // Computer control's first-run setup (plan §6.4).
      return parts.length === 2 && a === 'setup' ? { name: 'computerSetup' } : notFound(raw);
    case 'mission':
    case 'accounts':
    case 'gallery':
      return parts.length === 1 ? { name: head } : notFound(raw);
    default:
      return notFound(raw);
  }
}

const notFound = (raw: string): Route => ({ name: 'notFound', path: raw || '/' });

/** `{name:'session', conversationId:'c1', tab:'git'}` → `#/s/c1/git`. The chat tab is the bare session path. */
export function formatRoute(route: Route, query?: RouteQuery): string {
  const e = encodeURIComponent;
  let path: string;
  switch (route.name) {
    case 'home': path = '/home'; break;
    case 'onboarding': path = '/onboarding'; break;
    case 'workspace': path = `/w/${e(route.projectId)}`; break;
    case 'session': path = route.tab === 'chat' ? `/s/${e(route.conversationId)}` : `/s/${e(route.conversationId)}/${route.tab}`; break;
    case 'handoff': path = `/s/${e(route.conversationId)}/handoff/${e(route.toAccountId)}`; break;
    case 'routines': path = route.tab === 'runs' ? '/routines/runs' : '/routines'; break;
    case 'settings': path = route.section ? `/settings/${route.section}` : '/settings'; break;
    case 'computerSetup': path = '/computer/setup'; break;
    case 'mission': case 'accounts': case 'gallery': path = `/${route.name}`; break;
    case 'notFound': path = route.path.startsWith('/') ? route.path : `/${route.path}`; break;
  }
  return `#${path}${formatQuery(query)}`;
}

export function sameRoute(a: Route, b: Route): boolean {
  return formatRoute(a) === formatRoute(b);
}

/** Sticky params of the current location (hash query wins over location.search). */
export function currentStickyQuery(loc: Pick<Location, 'hash' | 'search'> = window.location): RouteQuery {
  const fromSearch = parseQuery(loc.search);
  const fromHash = parseHash(loc.hash).query;
  const out: RouteQuery = {};
  for (const k of STICKY_QUERY_KEYS) {
    const v = fromHash[k] ?? fromSearch[k];
    if (v !== undefined) (out as Record<string, string>)[k] = v;
  }
  return out;
}

/** Parse the live location (location.search params are merged under the hash's). */
export function readLocation(loc: Pick<Location, 'hash' | 'search'> = window.location): ParsedLocation {
  const parsed = parseHash(loc.hash);
  return { route: parsed.route, query: { ...parseQuery(loc.search), ...parsed.query } };
}

export interface NavigateOptions {
  replace?: boolean;
  /** Extra/overriding query params; sticky params are kept unless set to undefined here. */
  query?: RouteQuery;
}

/** Change the hash. Subscribers (subscribeLocation) are notified via hashchange. */
export function navigate(route: Route, o: NavigateOptions = {}): void {
  const query = { ...currentStickyQuery(), ...o.query };
  const next = formatRoute(route, query);
  if (window.location.hash === next) return;
  if (o.replace) {
    window.history.replaceState(window.history.state, '', next);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = next;
  }
}

/** Calls `cb` with the parsed location on every hash change. Returns an unsubscribe function. */
export function subscribeLocation(cb: (loc: ParsedLocation) => void): () => void {
  const onChange = () => cb(readLocation());
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

/** The project a route belongs to, when it names one directly. */
export function routeProjectId(route: Route): string | undefined {
  return route.name === 'workspace' ? route.projectId : undefined;
}

/** The conversation a route belongs to (session or handoff). */
export function routeConversationId(route: Route): string | undefined {
  return route.name === 'session' || route.name === 'handoff' ? route.conversationId : undefined;
}
