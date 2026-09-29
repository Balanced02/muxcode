// The renderer's only door to main (CLAUDE.md conventions): window.mux, or the in-memory mock in a plain browser.
// `?mock=<scenario>` (in the hash query or location.search) forces the mock even inside Electron, e.g. `#/home?mock=limited`.
// `?latency=<ms>` adds artificial latency to every mock call (loading states).

import type { MuxApi } from '@shared/ipc';
import { createMockMux, isMockScenario, type MockScenario } from '../mock/mockMux';
import { isComputerMockVariant } from '../mock/computerMock';
import { parseHash, parseQuery } from './router';

function readParam(key: string): string | undefined {
  if (typeof window === 'undefined') return undefined;
  return parseHash(window.location.hash).query[key] ?? parseQuery(window.location.search)[key];
}

/** Mock scenario requested by the URL, or undefined when none was requested. Unknown names fall back to 'default'. */
export function requestedMockScenario(): MockScenario | undefined {
  const raw = readParam('mock');
  if (raw === undefined) return undefined;
  return isMockScenario(raw) ? raw : 'default';
}

/** True when running inside Electron with the preload bridge. */
export const hasBridge: boolean = typeof window !== 'undefined' && window.mux !== undefined;

const forcedScenario = requestedMockScenario();

/** True when the renderer talks to the in-memory mock (plain browser, or `?mock=` forced). */
export const isMock: boolean = !hasBridge || forcedScenario !== undefined;

/** The scenario the mock was built with ('default' when the mock is used without `?mock=`). Undefined with the real bridge. */
export const mockScenario: MockScenario | undefined = isMock ? (forcedScenario ?? 'default') : undefined;

function createApi(): MuxApi {
  if (!isMock && typeof window !== 'undefined' && window.mux) return window.mux;
  const latency = Number(readParam('latency') ?? 0);
  const agents = readParam('agents') === 'crowd' ? 'crowd' : undefined;   // `?agents=crowd`: the Agents views' 30-agent workflow
  const computerParam = readParam('computer');                             // `?computer=<variant>`: computer control's state (computerMock.ts)
  const computer = computerParam && isComputerMockVariant(computerParam) ? computerParam : undefined;
  // A session window of the mock opens in a tab of its own, and only in a plain browser: the Electron preview mock has no second window.
  const openWindow = !hasBridge && typeof window !== 'undefined' ? (url: string) => void window.open(url, '_blank') : undefined;
  return createMockMux({
    scenario: mockScenario, latencyMs: Number.isFinite(latency) && latency > 0 ? latency : 0, agents, computer, ...(openWindow ? { openWindow } : {}),
  });
}

export const api: MuxApi = createApi();

/** Error text for notices and inline error states. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  return String(err);
}
