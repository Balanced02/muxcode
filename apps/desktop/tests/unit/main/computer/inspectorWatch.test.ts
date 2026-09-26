// The inspector watch (docs/ARCHITECTURE.md §5.21): an inspector opened in the running main process switches computer control off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INSPECTOR_POLL_MS, watchInspector } from '../../../../src/main/computer/inspectorWatch';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('watchInspector', () => {
  it('fires once when an inspector opens, and stops looking', () => {
    let url: string | undefined;
    const onOpened = vi.fn();
    const probe = vi.fn(() => url);
    watchInspector({ url: probe, onOpened });
    vi.advanceTimersByTime(INSPECTOR_POLL_MS * 3);
    expect(onOpened).not.toHaveBeenCalled();
    url = 'ws://127.0.0.1:9229/abc';
    vi.advanceTimersByTime(INSPECTOR_POLL_MS);
    expect(onOpened).toHaveBeenCalledTimes(1);
    const calls = probe.mock.calls.length;
    vi.advanceTimersByTime(INSPECTOR_POLL_MS * 5);
    expect(onOpened).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls.length).toBe(calls);
  });

  it('fires at once when the inspector is already open', () => {
    const onOpened = vi.fn();
    watchInspector({ url: () => 'ws://127.0.0.1:9229/abc', onOpened });
    expect(onOpened).toHaveBeenCalledTimes(1);
  });

  it('never fires after it is stopped', () => {
    let url: string | undefined;
    const onOpened = vi.fn();
    const stop = watchInspector({ url: () => url, onOpened });
    stop();
    url = 'ws://127.0.0.1:9229/abc';
    vi.advanceTimersByTime(INSPECTOR_POLL_MS * 5);
    expect(onOpened).not.toHaveBeenCalled();
  });
});
