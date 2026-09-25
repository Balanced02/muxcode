// @vitest-environment jsdom
// The Agents views' motion budget (DESIGN §7): hidden when the window is not visible, still under reduced motion, animate otherwise,
// following the media query's change events and visibilitychange. Also the in-memory view store's Office issue rules.
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { motionBudget, useMotionBudget } from '../../../../../src/renderer/src/components/session/agents/useMotionBudget';
import { OFFICE_MAX_CONTEXT_LOSSES, useAgentsViewStore } from '../../../../../src/renderer/src/state/agentsViewStore';

type Listener = () => void;

let reduce = false;
let listeners: Listener[] = [];
let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  reduce = false;
  listeners = [];
  visibility = 'visible';
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('reduce') && reduce;
    },
    media: query,
    addEventListener: (_: string, l: Listener) => listeners.push(l),
    removeEventListener: (_: string, l: Listener) => {
      listeners = listeners.filter((x) => x !== l);
    },
  }));
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useMotionBudget', () => {
  it('animate by default, still under reduced motion, hidden when the window is hidden', () => {
    const { result, unmount } = renderHook(() => useMotionBudget());
    expect(result.current).toBe('animate');
    act(() => {
      reduce = true;
      listeners.forEach((l) => l());
    });
    expect(result.current).toBe('still');
    act(() => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current).toBe('hidden');
    act(() => {
      visibility = 'visible';
      reduce = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(result.current).toBe('animate');
    unmount();
    expect(listeners).toHaveLength(0);
  });

  it('reads the same rules without React', () => {
    reduce = true;
    expect(motionBudget()).toBe('still');
    visibility = 'hidden';
    expect(motionBudget()).toBe('hidden');
  });
});

describe('agentsViewStore', () => {
  beforeEach(() => useAgentsViewStore.setState({ byConv: {}, office: { losses: 0 } }));

  it('keeps the view, scope and open agent per conversation; picking a scope closes the monitor', () => {
    const s = useAgentsViewStore.getState();
    s.setView('c1', 'list');
    s.setOpen('c1', 'wf#2');
    s.setView('c2', 'office');
    expect(useAgentsViewStore.getState().byConv).toEqual({ c1: { view: 'list', openKey: 'wf#2' }, c2: { view: 'office' } });
    s.setScope('c1', 'agents');
    expect(useAgentsViewStore.getState().byConv.c1).toEqual({ view: 'list', scopeKey: 'agents', openKey: undefined });
  });

  it('an Office issue is retryable until the second lost context, after which it stays', () => {
    const s = useAgentsViewStore.getState();
    s.reportOfficeIssue('Failed to fetch the office chunk.');
    expect(useAgentsViewStore.getState().office).toEqual({ issue: { reason: 'Failed to fetch the office chunk.', retryable: true }, losses: 0 });
    s.clearOfficeIssue();
    expect(useAgentsViewStore.getState().office).toEqual({ losses: 0 });
    for (let i = 1; i <= OFFICE_MAX_CONTEXT_LOSSES; i++) {
      s.reportOfficeIssue('The graphics context was lost.', { contextLost: true });
      expect(useAgentsViewStore.getState().office.issue?.retryable).toBe(i < OFFICE_MAX_CONTEXT_LOSSES);
      s.clearOfficeIssue();
    }
    expect(useAgentsViewStore.getState().office.issue).toEqual({ reason: 'The graphics context was lost.', retryable: false });
  });
});
