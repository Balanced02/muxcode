// In-memory MuxApi for developing and screenshotting the renderer in a plain browser (docs/ARCHITECTURE.md §6).
// Composes the placeholder state (data.ts) with one module per area so each renderer agent owns its slice:
//   setupMock.ts    setup.*, accounts login + shell alias          (renderer-onboarding)
//   sessionMock.ts  conversations.* (non-handoff), files.*         (renderer-session)
//   gitMock.ts      git.*                                          (renderer-panels)
//   terminalMock.ts terminal.*                                     (renderer-panels)
//   handoffMock.ts  previewSwitch/handoffPreview/regenerate/continueOn, usage.rankFor (renderer-switching)
//   remoteMock.ts   remote.*                                       (renderer-settings)
//   computerMock.ts computer.*, conversations.setComputer, computer card answers (`?computer=<variant>`)
//   windowsMock.ts  windows.* (session windows: the bookkeeping, and a tab of its own in a plain browser)
//   mockMux.ts      app.*, accounts list/update/refresh/forget/default/mcp, usage.getAll/refresh, projects.*, activity.*, events
// Scenarios (`?mock=` in the URL, see lib/api.ts): default | limited | near-limit | disconnected | empty | onboarding | running | plan | inbox
// (Mission Control's inbox story, inboxScenario.ts) | grok (a Grok account and a resolved grok, AppInfo.grokBinary) | release (no
// bundled claude: the system install runs, AppInfo.binary.bundled false).
// Browser-only code: no node/electron imports. It never calls unimplemented shared stubs.

import type { Project } from '@shared/models';
import type { MuxApi } from '@shared/ipc';
import { accountMonogram } from '@shared/accounts';
import { createMockContext, type MockMuxOptions } from './context';
import { createGitMock } from './gitMock';
import { createHandoffMock } from './handoffMock';
import { createSessionMock } from './sessionMock';
import { createSetupMock } from './setupMock';
import { createTerminalMock } from './terminalMock';
import { createPromptsMock } from './promptsMock';
import { createRoutinesMock } from './routinesMock';
import { createBrowserMock } from './browserMock';
import { createRemoteMock } from './remoteMock';
import { createStorageMock } from './storageMock';
import { createComputerMock } from './computerMock';
import { createWindowsMock } from './windowsMock';

export type { MockMuxOptions } from './context';
export {
  MOCK_ACCOUNT_IDS, MOCK_MAIN_CONVERSATION_ID, MOCK_PROJECT_IDS, MOCK_ROUTINE_CONVERSATION_ID, MOCK_ROUTINE_ID, MOCK_SCENARIOS, isMockScenario, type MockScenario,
} from './data';

export function createMockMux(o: MockMuxOptions = {}): MuxApi {
  const ctx = createMockContext(o);
  const { data } = ctx;

  const setupMock = createSetupMock(ctx);
  // Archive, remove and project removal close a session's window, as main's handlers do (closeFor).
  const windowsMock = createWindowsMock(ctx);
  const sessionMock = createSessionMock(ctx, { closeFor: windowsMock.closeFor });
  const handoffMock = createHandoffMock(ctx, sessionMock.conversations.send);
  const computerMock = createComputerMock(ctx);

  const api: MuxApi = {
    app: {
      getInfo: () => ctx.reply({
        name: 'MuxCode' as const, version: '0.1.0-mock', platform: 'darwin', home: ctx.home,
        userDataDir: `${ctx.home}/Library/Application Support/MuxCode`, binary: data.binary, settings: data.settings, git: data.git,
        ...(data.grokBinary ? { grokBinary: data.grokBinary } : {}),
        ...(data.copilotBinary ? { copilotBinary: data.copilotBinary } : {}),
        ...(data.codexBinary ? { codexBinary: data.codexBinary } : {}),
      }),
      updateSettings: (patch) => {
        // `uiScale` round-trips here like any other setting, but nothing actually zooms in the browser build: the scale is a
        // Chromium page-zoom factor that only the Electron main process can set (ARCHITECTURE §5.10).
        data.settings = { ...data.settings, ...patch };
        ctx.emit({ type: 'settings.changed', settings: data.settings });   // as main does (ARCHITECTURE §5.10)
        return ctx.reply(data.settings);
      },
      openExternal: (url) => {
        if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
        return ctx.reply(undefined);
      },
      pickDirectory: () => ctx.reply(`${ctx.home}/Projects/harbor`),
      revealPath: () => ctx.reply(undefined),
      copyText: async (text) => {
        try {
          await navigator.clipboard?.writeText(text);
        } catch {
          /* ignore in mock */
        }
      },
      // Settings › Notifications (DESIGN §6.16): main owns every notification and every sound, so the mock only has to answer.
      // A browser has neither a dock nor /System/Library/Sounds, so the section is fully usable here and simply stays quiet.
      testNotification: () => ctx.reply(undefined),
    },

    setup: setupMock.setup,

    accounts: {
      list: () => ctx.reply(data.accounts),
      update: (id, patch) => {
        const a = ctx.findAccount(id);
        if (patch.alias !== undefined) {
          a.alias = patch.alias;
          a.monogram = accountMonogram(patch.alias);
          if (a.shellAlias?.installedByApp) a.shellAlias = { ...a.shellAlias, name: patch.alias };
          delete a.needsNaming;   // AccountService.update: an alias answers Name this account
        }
        if (patch.color !== undefined) a.color = patch.color;
        if (patch.tierWeight !== undefined) a.tierWeight = patch.tierWeight;
        ctx.emitAccounts();
        return ctx.reply(a);
      },
      refresh: (id) => {
        const a = ctx.findAccount(id);
        a.lastCheckedAt = ctx.now();
        ctx.emitAccounts();
        return ctx.reply(a);
      },
      forget: (id) => {
        const a = ctx.findAccount(id);
        data.accounts = data.accounts.filter((x) => x.id !== id);
        data.usage = data.usage.filter((u) => u.accountId !== id);
        ctx.logActivity({ kind: 'account_disconnected', text: `Disconnected ${a.alias}`, accountId: id });
        ctx.emitAccounts();
        ctx.emitUsage();
        return ctx.reply(undefined);
      },
      removeAppOwned: (id) => {
        const a = ctx.findAccount(id);
        if (!a.appOwned) return ctx.fail('Only accounts created by MuxCode can be removed');
        return api.accounts.forget(id);
      },
      ...setupMock.accounts,
      setDefault: (accountId) => {
        if (accountId !== null) ctx.findAccount(accountId);
        data.settings = { ...data.settings, defaultAccountId: accountId ?? undefined };
        ctx.emit({ type: 'settings.changed', settings: data.settings });
        return ctx.reply(data.settings);
      },
      mcpServers: (accountId, cwd) => {
        const a = ctx.findAccount(accountId);
        const project = cwd === `${ctx.home}/Projects/harbor` ? [{ name: 'playwright', source: 'project' as const }] : [];
        return ctx.reply([...(a.mcpServers ?? []), ...project]);
      },
    },

    usage: {
      getAll: () => ctx.reply(data.usage),
      refresh: async (accountId) => {
        for (const u of data.usage) {
          if (accountId && u.accountId !== accountId) continue;
          if (u.snapshot) u.snapshot = { ...u.snapshot, observedAt: ctx.now(), source: 'probe' };
        }
        ctx.emitUsage();
        return ctx.reply(data.usage);
      },
      ...handoffMock.usage,
    },

    projects: {
      list: () => ctx.reply(data.projects),
      add: (path) => {
        const existing = data.projects.find((p) => p.path === path);
        if (existing) return ctx.reply(existing);
        const p: Project = { id: `proj-${ctx.uuid().slice(0, 8)}`, path, name: path.split('/').filter(Boolean).at(-1) ?? path, addedAt: ctx.now(), lastOpenedAt: ctx.now() };
        data.projects.push(p);
        ctx.logActivity({ kind: 'workspace_created', text: `Added project ${p.name}`, projectId: p.id });
        ctx.emitProjects();
        return ctx.reply(p);
      },
      update: (id, patch) => {
        const p = ctx.findProject(id);
        Object.assign(p, patch);
        ctx.emitProjects();
        return ctx.reply(p);
      },
      remove: (id) => {
        for (const c of data.conversations) if (c.projectId === id) windowsMock.closeFor(c.id);
        windowsMock.closeForProject(id);
        data.projects = data.projects.filter((p) => p.id !== id);
        data.conversations = data.conversations.filter((c) => c.projectId !== id);
        ctx.emitProjects();
        ctx.emitSummaries();
        return ctx.reply(undefined);
      },
      sessions: (projectId) =>
        ctx.reply({
          conversations: data.conversations.filter((c) => c.projectId === projectId && !c.archived),
          discovered: data.discovered.filter((d) => data.projects.find((p) => p.id === projectId)?.path === d.cwd),
        }),
      recentRepos: () => ctx.reply(data.recentRepos),
      clone: async (url, parentDir) => {
        const name = url.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).at(-1) ?? 'repo';
        await ctx.sleep(300);
        return api.projects.add(`${parentDir.replace(/\/+$/, '')}/${name}`);
      },
      summaries: () => ctx.reply(ctx.summaries()),
    },

    conversations: {
      ...sessionMock.conversations,
      ...handoffMock.conversations,
      setComputer: computerMock.setComputer,
      // A computer card is MuxCode's own (plan §5.1): its answer goes to computer control, never to the session's CLI.
      respondPermission: (id, requestId, decision) => {
        const request = data.live.get(id)?.pendingPermissions.find((p) => p.requestId === requestId);
        return request?.computer
          ? computerMock.respondPermission(id, request, decision)
          : sessionMock.conversations.respondPermission(id, requestId, decision);
      },
    },
    git: createGitMock(ctx),
    files: sessionMock.files,
    activity: {
      list: (limit = 50) => ctx.reply([...data.activity].sort((a, b) => b.ts - a.ts).slice(0, limit)),
    },
    routines: createRoutinesMock(ctx, sessionMock.conversations),
    prompts: createPromptsMock(ctx),
    browser: createBrowserMock(ctx),
    terminal: createTerminalMock(ctx),
    storage: createStorageMock(ctx),
    remote: createRemoteMock(ctx),
    computer: computerMock.computer,
    windows: windowsMock.windows,

    onEvent: (cb) => ctx.addListener(cb),
    pathForFile: (file) => (file as File & { path?: string }).path ?? '',
  };

  return asyncOnly(api);
}

/**
 * Every invokable MuxApi method behaves like ipcRenderer.invoke: it always returns a promise, so a synchronous throw in a slice
 * (e.g. ctx.findConversation on an unknown id) becomes a rejection instead of escaping a `.then().catch()` chain.
 * Methods are wrapped in place, so slices that call `api.<group>.<method>` internally get the same behaviour.
 */
function asyncOnly(api: MuxApi): MuxApi {
  for (const [group, methods] of Object.entries(api)) {
    if (typeof methods !== 'object' || methods === null) continue;   // onEvent / pathForFile stay synchronous (preload-local)
    const table = methods as Record<string, unknown>;
    for (const [name, fn] of Object.entries(table)) {
      if (typeof fn !== 'function') continue;
      table[name] = (...args: unknown[]) => {
        try {
          return Promise.resolve((fn as (...a: unknown[]) => unknown).apply(table, args));
        } catch (err) {
          return Promise.reject(err instanceof Error ? err : new Error(`mock ${group}.${name}: ${String(err)}`));
        }
      };
    }
  }
  return api;
}
