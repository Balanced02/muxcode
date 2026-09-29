import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import type { GetUsageResponse } from '@shared/protocol';
import { EVENT_CHANNEL, IPC_CHANNELS, splitChannel } from '@shared/ipc';
import { createTranscriptState } from '@shared/transcript/reducer';
import { USAGE_LIMIT_ERROR_PREFIXES } from '@shared/usage/classify';
import * as rank from '@shared/usage/rank';
import * as format from '@shared/usage/format';

describe('shared contracts', () => {
  it('exposes the IPC channel list', () => {
    expect(EVENT_CHANNEL).toBe('mux:event');
    expect(new Set(IPC_CHANNELS).size).toBe(IPC_CHANNELS.length);
    for (const channel of IPC_CHANNELS) {
      expect(channel).toMatch(/^(app|setup|accounts|usage|projects|conversations|git|files|activity|routines|prompts|browser|terminal|storage|remote|computer|windows):[A-Za-z]+$/);
    }
    expect(splitChannel('accounts:beginLogin')).toEqual({ group: 'accounts', method: 'beginLogin' });
    expect(IPC_CHANNELS).toContain('conversations:continueOn');
  });

  it('loads shared modules', () => {
    const s = createTranscriptState();
    expect(s.items).toEqual([]);
    expect(s.index.size).toBe(0);
    expect(USAGE_LIMIT_ERROR_PREFIXES).toContain("You've hit your");
    expect(typeof rank.rankAccounts).toBe('function');
    expect(typeof format.usageBand).toBe('function');
  });

  it('type-level contracts compile', () => {
    const usage: GetUsageResponse = {
      subscription_type: 'max',
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: 3, resets_at: '2026-09-16T13:30:00.355841+00:00' }, nimbus_quill: null },
    };
    const item: ChatItem = { kind: 'user', id: 'u1', text: 'hi', ts: 0, segmentIndex: 0 };
    expect(usage.rate_limits?.five_hour?.utilization).toBe(3);
    expect(item.kind).toBe('user');
  });
});
