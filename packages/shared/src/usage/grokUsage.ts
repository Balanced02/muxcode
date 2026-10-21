// Grok usage (pure; docs/ARCHITECTURE.md §2e, §5.7; TF 10.8, TF 10.12). Weekly credits are the `seven_day` window, labelled "Weekly
// credits", on a snapshot tagged `provider: 'grok'` (grok design D9): `seven_day` is already account-wide in ranking, availability and
// classification, so every consumer and an older phone read it unchanged. Only a USAGE_PERIOD_TYPE_WEEKLY period becomes that window;
// any other period (`monthlyLimit` exists in the binary, TF 10.8, never seen) gives no window and a note, rather than a monthly number
// shown as a week. Everything leaves here as percent (0–100) and epoch ms.

import type { UsageWindow } from '../models';
import { decodeBilling, GROK_WEEKLY_PERIOD } from '../grok/wire';

/** The label of a Grok account's one window (DESIGN §6.7: the Usage column and the usage popover read it as is). */
export const GROK_WEEKLY_CREDITS_LABEL = 'Weekly credits';

/** What MuxCode keeps of one `_x.ai/billing` answer (TF 10.8). Epoch ms. */
export interface GrokBilling {
  /** 0–100 as far as seen (TF 10.8: integer-valued after light use); null when absent. Not clamped here. */
  creditUsagePercent: number | null;
  periodType?: string;
  /** `config.currentPeriod.end`: the reset time, and the only one anywhere (TF 10.8). */
  periodEnd: number | null;
  /** A display name ("SuperGrok", …), not an enum code (TF 10.3). */
  subscriptionTier?: string;
}

/** `USAGE_PERIOD_TYPE_MONTHLY` -> `monthly`; anything that is not that shape is shown as given. */
function periodName(type: string): string {
  const m = /^USAGE_PERIOD_TYPE_([A-Z_]+)$/.exec(type);
  return m ? m[1]!.toLowerCase().replace(/_/g, ' ') : type;
}

/**
 * The windows of one `_x.ai/billing` answer: a weekly period is one `seven_day` window labelled "Weekly credits", its `usedPct` the
 * credit percentage clamped to 0–100 (null when absent) and its `resetsAt` `currentPeriod.end` as epoch ms (ISO with `+00:00`, TF 10.8;
 * null when unreadable). Any other period, or none, gives no window and an `error` saying why. Something that is not a billing answer
 * at all gives no `billing` either. Lenient: unknown fields are ignored, never thrown on.
 */
export function windowsFromGrokBilling(raw: unknown): { billing?: GrokBilling; windows: UsageWindow[]; error?: string } {
  const b = decodeBilling(raw);
  if (!b) return { windows: [], error: 'Grok answered the credits check with nothing MuxCode can read' };
  const billing: GrokBilling = { creditUsagePercent: b.creditUsagePercent, periodEnd: b.periodEnd };
  if (b.periodType !== undefined) billing.periodType = b.periodType;
  if (b.subscriptionTier !== undefined) billing.subscriptionTier = b.subscriptionTier;
  if (b.periodType !== GROK_WEEKLY_PERIOD) {
    const error = b.periodType === undefined
      ? 'Grok reports no credit period'
      : `Grok reports a ${periodName(b.periodType)} credit period MuxCode does not show yet`;
    return { billing, windows: [], error };
  }
  const pct = b.creditUsagePercent;
  const usedPct = pct === null ? null : Math.min(100, Math.max(0, pct));
  return { billing, windows: [{ key: 'seven_day', label: GROK_WEEKLY_CREDITS_LABEL, usedPct, resetsAt: b.periodEnd }] };
}
