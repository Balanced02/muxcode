// browser.* for the browser mock (ARCHITECTURE §5.19): two agent browser profiles (Harbor tools running with a tab, Client portal stopped),
// Google Chrome found, and the same name rules as BrowserProfiles. Opening a profile to sign in keeps it signing in until it is stopped
// (Done signing in), like a sign-in Chrome that keeps running after its window closes.

import type { MuxApi } from '@shared/ipc';
import { BROWSER_PROFILE_COLORS, cleanProfileName, type BrowserProfile, type BrowserProfileStatus } from '@shared/browser';
import type { MockContext } from './context';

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
        if (patch && typeof patch.showWindow === 'boolean' && patch.showWindow !== p.showWindow) {
          p.showWindow = patch.showWindow;
          setStatus({ profileId: id, state: 'stopped', tabs: 0 });
        }
        if (patch && typeof patch.color === 'string') p.color = patch.color;
        emitProfiles();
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
      setStatus({ profileId: id, state: 'stopped', tabs: 0 });
      return ctx.reply(undefined);
    },
    // Like AgentBrowser: only a running, non-headless Chrome has a window, and the flag is not stored on the profile.
    setWindowVisible: (id, visible) => {
      const status = statusOf(id);
      if (status.state === 'running' && status.windowVisible !== undefined) setStatus({ ...status, windowVisible: visible });
      return ctx.reply(undefined);
    },
    // §5.19a: the browser-only dev mode has no Chrome to cast, so the mirror reports itself as not streaming and the panel says so.
    // Frames are deliberately not faked — a made-up picture of a page is worse than an honest empty state.
    watch: (conversationId) => {
      const view = { conversationId, streaming: false, tabs: 0 };
      ctx.emit({ type: 'browser.view', view });
      return ctx.reply(view);
    },
    unwatch: () => ctx.reply(undefined),
  };
}
