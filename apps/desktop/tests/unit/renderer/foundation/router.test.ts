// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  currentStickyQuery, formatQuery, formatRoute, navigate, parseHash, readLocation, routeConversationId, routeProjectId, subscribeLocation,
  type Route,
} from '../../../../src/renderer/src/lib/router';
import { BACK_ROUTES, useUiStore } from '../../../../src/renderer/src/state/uiStore';

describe('router: parseHash / formatRoute (ARCHITECTURE §6 route table)', () => {
  const cases: [string, Route][] = [
    ['#/home', { name: 'home' }],
    ['#/onboarding', { name: 'onboarding' }],
    ['#/w/proj-harbor', { name: 'workspace', projectId: 'proj-harbor' }],
    ['#/s/conv-carer-home', { name: 'session', conversationId: 'conv-carer-home', tab: 'chat' }],
    ['#/s/conv-carer-home/git', { name: 'session', conversationId: 'conv-carer-home', tab: 'git' }],
    ['#/s/conv-carer-home/terminal', { name: 'session', conversationId: 'conv-carer-home', tab: 'terminal' }],
    ['#/s/conv-carer-home/handoff/acc-claude', { name: 'handoff', conversationId: 'conv-carer-home', toAccountId: 'acc-claude' }],
    ['#/mission', { name: 'mission' }],
    ['#/accounts', { name: 'accounts' }],
    ['#/routines', { name: 'routines' }],
    ['#/routines/runs', { name: 'routines', tab: 'runs' }],
    ['#/settings', { name: 'settings' }],
    ['#/gallery', { name: 'gallery' }],
  ];

  it.each(cases)('%s round-trips', (hash, route) => {
    expect(parseHash(hash).route).toEqual(route);
    expect(formatRoute(route)).toBe(hash);
  });

  it('treats an empty hash as home and the chat tab as the bare session path', () => {
    expect(parseHash('').route).toEqual({ name: 'home' });
    expect(parseHash('#/').route).toEqual({ name: 'home' });
    expect(parseHash('#/s/c1/chat').route).toEqual({ name: 'session', conversationId: 'c1', tab: 'chat' });
    expect(formatRoute({ name: 'session', conversationId: 'c1', tab: 'chat' })).toBe('#/s/c1');
  });

  it('returns notFound for unknown paths, unknown tabs and extra segments', () => {
    expect(parseHash('#/nope').route).toEqual({ name: 'notFound', path: '/nope' });
    expect(parseHash('#/s/c1/diffs').route.name).toBe('notFound');
    expect(parseHash('#/w/p1/extra').route.name).toBe('notFound');
    expect(parseHash('#/s/c1/handoff').route.name).toBe('notFound');
    expect(parseHash('#/mission/x').route.name).toBe('notFound');
    expect(parseHash('#/routines/history').route.name).toBe('notFound');
    expect(parseHash('#/routines/runs/x').route.name).toBe('notFound');
  });

  it('encodes and decodes ids', () => {
    const route: Route = { name: 'workspace', projectId: 'proj/with space' };
    const hash = formatRoute(route);
    expect(hash).toBe('#/w/proj%2Fwith%20space');
    expect(parseHash(hash).route).toEqual(route);
  });

  it('parses query params after "?" (mock scenario, theme) and drops invalid themes', () => {
    expect(parseHash('#/home?mock=limited&theme=light').query).toEqual({ mock: 'limited', theme: 'light' });
    expect(parseHash('#/home?theme=sepia&x=1').query).toEqual({ x: '1' });
    expect(parseHash('#/s/c1/git?mock=running').route).toEqual({ name: 'session', conversationId: 'c1', tab: 'git' });
    expect(formatRoute({ name: 'mission' }, { mock: 'empty', theme: 'dark' })).toBe('#/mission?mock=empty&theme=dark');
    expect(formatQuery({ mock: undefined })).toBe('');
  });

  it('extracts the project / conversation a route names', () => {
    expect(routeProjectId({ name: 'workspace', projectId: 'p1' })).toBe('p1');
    expect(routeConversationId({ name: 'handoff', conversationId: 'c1', toAccountId: 'a' })).toBe('c1');
    expect(routeConversationId({ name: 'home' })).toBeUndefined();
  });
});

describe('router: navigate + location (jsdom)', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('reads location.search params under the hash query', () => {
    expect(readLocation({ hash: '#/home?theme=dark', search: '?mock=empty&theme=light' }).query).toEqual({ mock: 'empty', theme: 'dark' });
    expect(currentStickyQuery({ hash: '#/home?x=1', search: '?mock=limited' })).toEqual({ mock: 'limited' });
  });

  it('keeps sticky mock/theme params and notifies subscribers', async () => {
    window.location.hash = '#/home?mock=limited&theme=light&other=1';
    const seen: string[] = [];
    const off = subscribeLocation((loc) => seen.push(`${loc.route.name}:${loc.query.mock}:${loc.query.theme}:${loc.query.other}`));
    navigate({ name: 'session', conversationId: 'conv-carer-home', tab: 'git' });
    expect(window.location.hash).toBe('#/s/conv-carer-home/git?mock=limited&theme=light');
    await new Promise((r) => setTimeout(r, 0));
    navigate({ name: 'mission' }, { replace: true, query: { theme: undefined } });
    expect(window.location.hash).toBe('#/mission?mock=limited');
    off();
    expect(seen).toContain('session:limited:light:undefined');
    expect(seen.at(-1)).toBe('mission:limited:undefined:undefined');
  });
});

describe('router: the Routines tabs and Back (uiStore)', () => {
  const initialUi = useUiStore.getState();
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    useUiStore.setState(initialUi, true);
  });
  /** Navigate like the app: hash change -> subscribeLocation -> setLocation (bootstrap is not running here). */
  const go = (route: Route) => {
    useUiStore.getState().navigate(route);
    useUiStore.getState().setLocation(readLocation());
  };

  it('a tab change is a history entry but not a Back target; Back from a run\'s session returns to #/routines/runs', () => {
    window.history.replaceState(null, '', '/#/home');
    useUiStore.setState({ ...initialUi, route: { name: 'home' }, query: {}, backStack: [], canGoBack: false }, true);
    go({ name: 'routines' });
    go({ name: 'routines', tab: 'runs' });
    expect(window.location.hash).toBe('#/routines/runs');
    expect(useUiStore.getState().backStack).toEqual([{ name: 'home' }]);   // the Routines tab is not recorded
    go({ name: 'session', conversationId: 'conv-routine-pr-summary', tab: 'chat' });

    useUiStore.getState().back();
    useUiStore.getState().setLocation(readLocation());
    expect(window.location.hash).toBe('#/routines/runs');
    expect(useUiStore.getState().route).toEqual({ name: 'routines', tab: 'runs' });
    useUiStore.getState().back();
    useUiStore.getState().setLocation(readLocation());
    expect(useUiStore.getState().route).toEqual({ name: 'home' });
    expect(BACK_ROUTES.has('routines')).toBe(true);   // Esc goes back on both tabs
  });
});
