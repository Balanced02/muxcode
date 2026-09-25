// browser.* for the browser mock (ARCHITECTURE §5.19, §5.19a): two agent browser profiles (Harbor tools running, Client portal stopped),
// Google Chrome found, and the same name rules as BrowserProfiles. Opening a profile to sign in keeps it signing in until it is stopped
// (Done signing in), like a sign-in Chrome that keeps running after its window closes.
//
// The in-app browser behaves like AgentBrowser's for the chrome around the page: tabs, the viewed tab, follow, navigation, prompts and B9's
// activity. "Import from calendar" (Harbor tools) has two tabs — Claude's "Harbor desk" and the owner's "Moorings" — and while its browser is
// on screen Claude "uses" it for 2 s every 10 s. There is no Chrome here, so its frames are an unmistakable placeholder card
// (browserPlaceholder.ts), never a picture of a site; a toggle, a text box, "Show dialog" and "Choose" answer the owner's input.
//
// Show window (DESIGN §6.14) as main has it: a running Chrome of a profile with Show window on has a window (windowVisible), a tab the owner
// opens beside others in it is a background tab Chrome draws nothing of (no frames, `background`), and turning Show window off closes the
// Chrome unless a browser tool runs on it — then it keeps its window until it next starts.

import type { MuxApi } from '@shared/ipc';
import {
  BROWSER_ADDRESS_REFUSED, BROWSER_NO_PROFILE, BROWSER_PROFILE_COLORS, BROWSER_TAB_CLOSED, browserAddressTarget, clampViewport, cleanProfileName,
  frameBox, idleActivity, isBrowserClipboardAction, isBrowserInputEvent, isBrowserNavAction, isBrowserPromptAnswer, isBrowserSurfaceSize, pickSurface,
  type BrowserActivity, type BrowserCursor, type BrowserInputEvent, type BrowserProfile, type BrowserProfileStatus, type BrowserSurfaceSize,
  type BrowserTab, type BrowserView,
} from '@shared/browser';
import type { MockContext } from './context';
import { MOCK_BROWSER_CONVERSATION_ID } from './data';
import { canPaintPlaceholder, paintPlaceholder, placeholderCursor, placeholderHit, type PlaceholderTabState } from './browserPlaceholder';

/** One session's in-app browser in the browser-only build. */
interface MockBrowserSession {
  tabs: BrowserTab[];
  viewedTabId?: string;
  agentTabId?: string;
  agentActive: boolean;
  agentTool?: string;
  follow: boolean;
  watched: boolean;
  surfaces: Map<string, BrowserSurfaceSize>;
  pages: Map<string, PlaceholderTabState>;
  seq: number;
  cursor?: BrowserCursor;
  painting?: boolean;
  repaint?: boolean;
  timer?: ReturnType<typeof setInterval>;
}

export function createBrowserMock(ctx: MockContext): MuxApi['browser'] {
  const { data } = ctx;
  const emitProfiles = () => ctx.emit({ type: 'browser.profiles', profiles: data.browserProfiles.map((p) => ({ ...p })) });
  const setStatus = (status: BrowserProfileStatus) => {
    data.browserStatuses.set(status.profileId, status);
    ctx.emit({ type: 'browser.status', status });
  };
  const statusOf = (id: string): BrowserProfileStatus => data.browserStatuses.get(id) ?? { profileId: id, state: 'stopped', tabs: 0 };
  const find = (id: string): BrowserProfile => {
    const p = data.browserProfiles.find((x) => x.id === id);
    if (!p) throw new Error('Unknown browser profile');
    return p;
  };
  const nameTaken = (name: string, except?: string) => data.browserProfiles.some((p) => p.id !== except && p.name.toLowerCase() === name.toLowerCase());

  const sessions = new Map<string, MockBrowserSession>();
  /** A browser tool runs for some session on the profile (status.agentActive). */
  const agentActiveOn = (profileId: string): boolean =>
    [...sessions.entries()].some(([conversationId, s]) => s.agentActive && profileOf(conversationId) === profileId);
  /** The profile's status with agentActive as it is now (running only). */
  const withAgent = (status: BrowserProfileStatus): BrowserProfileStatus => {
    const { agentActive: _was, ...rest } = status;
    return rest.state === 'running' && agentActiveOn(rest.profileId) ? { ...rest, agentActive: true } : rest;
  };
  /** Its Chrome closed: every session's tabs in it are gone (stopProfile, and a Show window change while no tool runs). */
  const stopChrome = (id: string) => {
    setStatus({ profileId: id, state: 'stopped', tabs: 0 });
    for (const [conversationId, s] of sessions) {
      if (profileOf(conversationId) !== id || !s.tabs.length) continue;
      s.tabs = [];
      s.pages.clear();
      s.viewedTabId = undefined;
      s.agentTabId = undefined;
      changed(conversationId);
    }
  };
  const newSession = (): MockBrowserSession =>
    ({ tabs: [], follow: true, watched: false, agentActive: false, surfaces: new Map(), pages: new Map(), seq: 0 });
  const titleFor = (url: string): string => {
    try {
      return url === 'about:blank' ? '' : new URL(url).hostname;
    } catch {
      return '';
    }
  };
  const pageOf = (s: MockBrowserSession, tab: BrowserTab): PlaceholderTabState => {
    let page = s.pages.get(tab.id);
    if (!page) s.pages.set(tab.id, (page = { title: tab.title || titleFor(tab.url) || 'New tab', url: tab.url, toggled: false, clicks: 0, text: '', textFocused: false }));
    page.title = tab.title || titleFor(tab.url) || 'New tab';
    page.url = tab.url;
    return page;
  };
  const sessionOf = (conversationId: string): MockBrowserSession => {
    let s = sessions.get(conversationId);
    if (!s) {
      s = newSession();
      sessions.set(conversationId, s);
      // The design state: Claude's tab and one the owner opened, in the Harbor tools profile's Chrome.
      if (conversationId === MOCK_BROWSER_CONVERSATION_ID && statusOf(data.conversations.find((c) => c.id === conversationId)?.browserProfileId ?? '').state === 'running') {
        const desk: BrowserTab = {
          id: 'mock-tab-harbor-desk', index: 0, url: 'https://desk.harbor.example.com/berths', title: 'Harbor desk', loading: false,
          canGoBack: true, canGoForward: false, openedBy: 'agent',
        };
        const moorings: BrowserTab = {
          id: 'mock-tab-moorings', index: 1, url: 'https://moorings.example.com/', title: 'Moorings', loading: false,
          canGoBack: false, canGoForward: false, openedBy: 'user',
        };
        s.tabs.push(desk, moorings);
        s.viewedTabId = desk.id;
        s.agentTabId = desk.id;
      }
    }
    return s;
  };
  const profileOf = (conversationId: string): string | undefined => {
    const id = data.conversations.find((c) => c.id === conversationId)?.browserProfileId;
    return id && data.browserProfiles.some((p) => p.id === id) ? id : undefined;
  };
  const known = (conversationId: string): boolean => data.conversations.some((c) => c.id === conversationId);
  const viewportOf = (s: MockBrowserSession) => {
    const size = pickSurface([...s.surfaces.values()]);
    return size ? { viewport: clampViewport(size), box: frameBox(size), dpr: size.dpr } : undefined;
  };
  const viewOf = (conversationId: string): BrowserView => {
    const s = sessionOf(conversationId);
    const profileId = profileOf(conversationId);
    const tabs = s.tabs.map((t, index) => ({ ...t, index }));
    const sized = viewportOf(s);
    return {
      conversationId, ...(profileId ? { profileId } : {}), chrome: profileId ? statusOf(profileId).state : 'stopped', tabs,
      ...(s.viewedTabId ? { viewedTabId: s.viewedTabId } : {}), ...(s.agentTabId ? { agentTabId: s.agentTabId } : {}),
      agentActive: s.agentActive, ...(s.agentActive && s.agentTool ? { agentTool: s.agentTool } : {}), follow: s.follow,
      streaming: s.watched && canPaintPlaceholder() && !!s.viewedTabId,
      ...(sized ? { viewport: sized.viewport, deviceScale: Math.min(2, Math.max(1, Math.round(sized.dpr))) } : {}),
    };
  };
  const activityOf = (conversationId: string): BrowserActivity => {
    const s = sessions.get(conversationId) ?? (conversationId === MOCK_BROWSER_CONVERSATION_ID ? sessionOf(conversationId) : undefined);
    if (!s) return idleActivity(conversationId);
    const agentTab = s.tabs.find((t) => t.id === s.agentTabId);
    const activity: BrowserActivity = { ...idleActivity(conversationId), tabs: s.tabs.length, agentActive: s.agentActive };
    if (s.agentActive && s.agentTool) activity.agentTool = s.agentTool;
    if (agentTab && /^https?:/.test(agentTab.url)) activity.agentUrl = agentTab.url;
    activity.waiting = s.tabs.some((t) => (t.prompt?.kind === 'dialog' && t.prompt.from === 'user') || t.prompt?.kind === 'files');
    return activity;
  };
  const changed = (conversationId: string) => {
    const s = sessionOf(conversationId);
    if (s.watched) ctx.emit({ type: 'browser.view', view: viewOf(conversationId) });
    ctx.emit({ type: 'browser.activity', activity: activityOf(conversationId) });
    paint(conversationId);
  };
  const tabOf = (conversationId: string, tabId: string): BrowserTab | undefined => sessions.get(conversationId)?.tabs.find((t) => t.id === tabId);

  /** Paints the viewed tab's placeholder and sends it as a frame; coalesced so a burst of moves costs one frame at a time. */
  const paint = (conversationId: string) => {
    const s = sessions.get(conversationId);
    if (!s?.watched || !canPaintPlaceholder()) return;
    if (s.painting) {
      s.repaint = true;
      return;
    }
    const tab = s.tabs.find((t) => t.id === s.viewedTabId);
    const sized = viewportOf(s);
    if (!tab || !sized || tab.background) return;   // Chrome draws nothing of a visible window's background tab (TF 5.14)
    s.painting = true;
    const scale = Math.min(sized.box.width / sized.viewport.width, sized.box.height / sized.viewport.height, 2);
    void paintPlaceholder(sized.viewport, scale, pageOf(s, tab)).then((frame) => {
      if (!frame || !s.watched || s.viewedTabId !== tab.id) return;
      s.seq += 1;
      ctx.emit({
        type: 'browser.frame',
        frame: {
          conversationId, tabId: tab.id, seq: s.seq, width: frame.width, height: frame.height,
          viewportWidth: sized.viewport.width, viewportHeight: sized.viewport.height, data: frame.data,
        },
      });
    }).catch(() => undefined).finally(() => {
      s.painting = false;
      if (s.repaint) {
        s.repaint = false;
        paint(conversationId);
      }
    });
  };

  /** While the design session's browser is on screen, Claude "uses" it for 2 s every 10 s (B9's live state, the marker, Follow). */
  const startAgentLoop = (conversationId: string) => {
    const s = sessionOf(conversationId);
    if (conversationId !== MOCK_BROWSER_CONVERSATION_ID || s.timer || typeof window === 'undefined') return;
    const profileStatus = () => {
      const profileId = profileOf(conversationId);
      if (profileId) setStatus(withAgent(statusOf(profileId)));
    };
    s.timer = setInterval(() => {
      if (!s.watched || !s.agentTabId) return;
      s.agentActive = true;
      s.agentTool = 'snapshot';
      if (s.follow) s.viewedTabId = s.agentTabId;
      changed(conversationId);
      profileStatus();
      setTimeout(() => {
        s.agentActive = false;
        s.agentTool = undefined;
        changed(conversationId);
        profileStatus();
      }, 2_000);
    }, 10_000);
  };

  /** The owner's input on a placeholder tab: a click toggles or opens a prompt, keys edit the text box, the pointer sets the cursor. */
  const applyInput = (conversationId: string, tab: BrowserTab, event: BrowserInputEvent) => {
    const s = sessionOf(conversationId);
    const sized = viewportOf(s);
    if (!sized) return;
    const page = pageOf(s, tab);
    if (event.kind === 'mouse') {
      if (event.type === 'move') {
        const cursor = placeholderCursor(sized.viewport, event.x, event.y);
        if (cursor !== s.cursor) {
          s.cursor = cursor;
          ctx.emit({ type: 'browser.cursor', conversationId, tabId: tab.id, cursor });
        }
        page.hover = event.x >= 0 && event.y >= 0 ? { x: event.x, y: event.y } : undefined;
        paint(conversationId);
        return;
      }
      if (event.type !== 'down' || event.button !== 'left') return;
      const hit = placeholderHit(sized.viewport, event.x, event.y);
      page.textFocused = hit === 'text';
      if (hit === 'toggle') {
        page.toggled = !page.toggled;
        page.clicks += 1;
      } else if (hit === 'dialog') {
        tab.prompt = { kind: 'dialog', id: ctx.uuid(), type: 'confirm', message: 'Release the berth at pontoon 4?', from: 'user' };
      } else if (hit === 'choose') {
        const r = { x: 56 + 304, y: 32 + 150, width: 110, height: 34 };
        tab.prompt = {
          kind: 'select', id: ctx.uuid(), ...r, selectedIndex: 0,
          options: [
            { label: 'Pontoon 1', value: 'p1', disabled: false, group: 'North' }, { label: 'Pontoon 2', value: 'p2', disabled: false, group: 'North' },
            { label: 'Pontoon 3 (closed)', value: 'p3', disabled: true, group: 'South' }, { label: 'Pontoon 4', value: 'p4', disabled: false, group: 'South' },
          ],
        };
      }
      changed(conversationId);
      return;
    }
    if (event.kind === 'key' && event.type === 'down' && page.textFocused) {
      if (event.key === 'Backspace') page.text = page.text.slice(0, -1);
      else if (event.text && event.text !== '\r' && !(event.modifiers & 4)) page.text = (page.text + event.text).slice(-80);
      paint(conversationId);
      return;
    }
    if (event.kind === 'ime' && event.type === 'commit' && page.textFocused) {
      page.text = (page.text + event.text).slice(-80);
      paint(conversationId);
    }
  };

  return {
    chrome: () => ctx.reply({ found: true, appPath: '/Applications/Google Chrome.app', executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', version: '152.0.7977.83' }),
    profiles: () => ctx.reply(data.browserProfiles.map((p) => ({ ...p }))),
    statuses: () => ctx.reply(data.browserProfiles.map((p) => statusOf(p.id))),
    createProfile: (input) => {
      const name = cleanProfileName(input?.name);
      if (!name) return ctx.fail('A profile needs a name');
      if (nameTaken(name)) return ctx.fail(`A profile named “${name}” already exists`);
      const profile: BrowserProfile = {
        id: `bprof-${Math.random().toString(36).slice(2, 10)}`, name, createdAt: ctx.now(), showWindow: input?.showWindow !== false,
        color: typeof input?.color === 'string' ? input.color : BROWSER_PROFILE_COLORS[data.browserProfiles.length % BROWSER_PROFILE_COLORS.length]!,
      };
      data.browserProfiles.push(profile);
      emitProfiles();
      return ctx.reply(profile);
    },
    updateProfile: (id, patch) => {
      try {
        const p = find(id);
        if (patch && 'name' in patch) {
          const name = cleanProfileName(patch.name);
          if (!name) return ctx.fail('A profile needs a name');
          if (nameTaken(name, id)) return ctx.fail(`A profile named “${name}” already exists`);
          p.name = name;
        }
        const flipped = !!patch && typeof patch.showWindow === 'boolean' && patch.showWindow !== p.showWindow;
        if (flipped) p.showWindow = patch.showWindow!;
        if (patch && typeof patch.color === 'string') p.color = patch.color;
        emitProfiles();
        // Like main: the Chrome closes and starts the new way next time, unless a browser tool runs on it (it keeps its mode meanwhile)
        // or it already runs the new way (turned the other way while a tool ran, then back).
        const status = statusOf(id);
        const matches = status.state === 'running' && (status.windowVisible !== undefined) === p.showWindow;
        if (flipped && status.state !== 'signing_in' && !(status.state === 'running' && agentActiveOn(id)) && !matches) stopChrome(id);
        return ctx.reply({ ...p });
      } catch (e) {
        return ctx.fail((e as Error).message);
      }
    },
    removeProfile: (id) => {
      try {
        find(id);
      } catch (e) {
        return ctx.fail((e as Error).message);
      }
      data.browserProfiles = data.browserProfiles.filter((p) => p.id !== id);
      data.browserStatuses.delete(id);
      for (const c of data.conversations) {
        if (c.browserProfileId !== id) continue;
        delete c.browserProfileId;
        ctx.touch(c);
        const live = data.live.get(c.id);
        if (live?.browser) ctx.setLive({ ...live, browser: undefined });
      }
      if (data.settings.defaultBrowserProfileId === id) delete data.settings.defaultBrowserProfileId;
      emitProfiles();
      return ctx.reply(undefined);
    },
    openProfile: (id) => {
      try {
        find(id);
      } catch (e) {
        return ctx.fail((e as Error).message);
      }
      if (statusOf(id).state !== 'signing_in') setStatus({ profileId: id, state: 'signing_in', tabs: 0 });
      return ctx.reply(undefined);
    },
    stopProfile: (id) => {
      stopChrome(id);
      return ctx.reply(undefined);
    },
    // Like AgentBrowser: only a running, non-headless Chrome has a window, and the flag is not stored on the profile.
    setWindowVisible: (id, visible) => {
      const status = statusOf(id);
      if (status.state === 'running' && status.windowVisible !== undefined) setStatus({ ...status, windowVisible: visible });
      return ctx.reply(undefined);
    },
    // §5.19a. Frames are the placeholder card (browserPlaceholder.ts): no Chrome here, and never a made-up picture of a site.
    watch: (conversationId) => {
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const s = sessionOf(conversationId);
      s.watched = true;
      startAgentLoop(conversationId);
      const view = viewOf(conversationId);
      ctx.emit({ type: 'browser.view', view });
      paint(conversationId);
      return ctx.reply(view);
    },
    unwatch: (conversationId) => {
      const s = sessions.get(conversationId);
      if (s) s.watched = false;
      return ctx.reply(undefined);
    },
    setViewport: (conversationId, surfaceId, size) => {
      if (size === null) {
        sessions.get(conversationId)?.surfaces.delete(surfaceId);
        return ctx.reply(undefined);
      }
      if (!isBrowserSurfaceSize(size)) return ctx.fail('Bad browser viewport');
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const s = sessionOf(conversationId);
      s.surfaces.set(surfaceId, size);
      if (s.watched) {
        ctx.emit({ type: 'browser.view', view: viewOf(conversationId) });
        paint(conversationId);
      }
      return ctx.reply(undefined);
    },
    input: (conversationId, tabId, event) => {
      if (!isBrowserInputEvent(event)) return ctx.fail('Bad browser input');
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const s = sessionOf(conversationId);
      const tab = tabOf(conversationId, tabId);
      if (!tab || tab.prompt?.kind === 'dialog') return ctx.reply(undefined);
      if (event.kind !== 'mouse' || event.type !== 'move') {
        if (s.follow || s.viewedTabId !== tabId) {
          s.follow = false;
          s.viewedTabId = tabId;
          changed(conversationId);
        }
      }
      applyInput(conversationId, tab, event);
      return ctx.reply(undefined);
    },
    clipboard: (conversationId, _tabId, action) => {
      if (!isBrowserClipboardAction(action)) return ctx.fail('Bad browser input');
      return known(conversationId) ? ctx.reply(undefined) : ctx.fail(`Unknown session: ${conversationId}`);
    },
    navigate: (conversationId, tabId, action) => {
      if (!isBrowserNavAction(action)) return ctx.fail('Bad browser input');
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const tab = tabOf(conversationId, tabId);
      if (!tab) return ctx.fail(BROWSER_TAB_CLOSED);
      if (action.kind === 'url') {
        const target = browserAddressTarget(action.input);
        if (!target) return ctx.fail(BROWSER_ADDRESS_REFUSED);
        tab.url = target.url;
        tab.title = target.search ? `${action.input.trim()} - Google Search` : titleFor(target.url);
        tab.canGoBack = true;
        tab.canGoForward = false;
      }
      const s = sessionOf(conversationId);
      s.follow = false;
      s.viewedTabId = tabId;
      changed(conversationId);
      return ctx.reply(undefined);
    },
    openTab: (conversationId, input) => {
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const profileId = profileOf(conversationId);
      if (!profileId) return ctx.fail(BROWSER_NO_PROFILE);
      const target = input === undefined ? undefined : browserAddressTarget(input);
      if (input !== undefined && input.trim() && !target) return ctx.fail(BROWSER_ADDRESS_REFUSED);
      const s = sessionOf(conversationId);
      const url = target?.url ?? 'about:blank';
      const status = statusOf(profileId);
      const running = status.state === 'running';
      // A Chrome started now has a window when the profile says so; a tab opened beside others in a window is made in the background,
      // and Chrome draws nothing of it (TF 5.14).
      const windowed = running ? status.windowVisible !== undefined : find(profileId).showWindow;
      const tab: BrowserTab = {
        id: `mock-tab-${ctx.uuid()}`, index: s.tabs.length, url, title: target?.search ? `${input!.trim()} - Google Search` : titleFor(url),
        loading: false, canGoBack: false, canGoForward: false, openedBy: 'user', ...(windowed && s.tabs.length > 0 ? { background: true } : {}),
      };
      s.tabs.push(tab);
      s.viewedTabId = tab.id;
      s.follow = false;
      setStatus(withAgent({
        ...(running ? status : {}), profileId, state: 'running', tabs: running ? status.tabs + 1 : s.tabs.length,
        ...(windowed ? { windowVisible: running ? status.windowVisible! : true } : {}),
      }));
      changed(conversationId);
      return ctx.reply({ ...tab });
    },
    closeTab: (conversationId, tabId) => {
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const s = sessionOf(conversationId);
      const at = s.tabs.findIndex((t) => t.id === tabId);
      if (at < 0) return ctx.reply(undefined);
      s.tabs.splice(at, 1);
      s.pages.delete(tabId);
      if (s.agentTabId === tabId) s.agentTabId = undefined;
      if (s.viewedTabId === tabId) s.viewedTabId = (s.tabs[at - 1] ?? s.tabs[at] ?? s.tabs.at(-1))?.id;
      const profileId = profileOf(conversationId);
      const status = profileId ? statusOf(profileId) : undefined;
      if (profileId && status?.state === 'running') setStatus({ ...status, tabs: Math.max(0, status.tabs - 1) });
      changed(conversationId);
      return ctx.reply(undefined);
    },
    selectTab: (conversationId, tabId) => {
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      if (!tabOf(conversationId, tabId)) return ctx.fail(BROWSER_TAB_CLOSED);
      const s = sessionOf(conversationId);
      s.viewedTabId = tabId;
      s.follow = false;
      changed(conversationId);
      return ctx.reply(viewOf(conversationId));
    },
    setFollow: (conversationId, follow) => {
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const s = sessionOf(conversationId);
      s.follow = follow === true;
      if (s.follow && s.agentTabId) s.viewedTabId = s.agentTabId;
      changed(conversationId);
      return ctx.reply(viewOf(conversationId));
    },
    answer: (conversationId, tabId, promptId, answer) => {
      if (!isBrowserPromptAnswer(answer)) return ctx.fail('Bad browser input');
      if (!known(conversationId)) return ctx.fail(`Unknown session: ${conversationId}`);
      const tab = tabOf(conversationId, tabId);
      if (!tab?.prompt || tab.prompt.id !== promptId || tab.prompt.kind !== answer.kind) return ctx.reply(undefined);
      const s = sessionOf(conversationId);
      const page = pageOf(s, tab);
      if (answer.kind === 'dialog') page.note = answer.accept ? 'The dialog was answered OK.' : 'The dialog was cancelled.';
      if (answer.kind === 'select' && tab.prompt.kind === 'select' && answer.index !== null) {
        page.note = `Chose ${tab.prompt.options[answer.index]?.label ?? 'nothing'}.`;
      }
      delete tab.prompt;
      changed(conversationId);
      return ctx.reply(undefined);
    },
    activities: () => {
      sessionOf(MOCK_BROWSER_CONVERSATION_ID);
      return ctx.reply([...sessions.keys()].map(activityOf).filter((a) => a.tabs > 0 || a.agentActive || a.waiting));
    },
  };
}
