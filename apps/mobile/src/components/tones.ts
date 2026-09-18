// Status colour, in one place (DESIGN §0 R1, §2 tokens).
//
// Both vocabularies land on the same six tokens: green for running, amber for anything waiting on a human, red for a stop,
// purple for work to review, grey for idle. Keeping the mapping here rather than in each component is what stops a "Needs you"
// dot in the list and a "Needs you" banner in the header drifting to two different ambers.

import type { RemoteTone } from '../session/remote';
import type { SessionTone } from '../session/status';
import type { ColourTokens } from '../theme/tokens';

export const SESSION_TONE_COLOUR: Readonly<Record<SessionTone, keyof ColourTokens>> = Object.freeze({
  running: 'success',
  'needs-you': 'warning',
  limited: 'warning',
  error: 'error',
  review: 'purple',
  idle: 'text3',
});

/** The softer text tone of the same colour, for a detail line that must still pass contrast at 11 px. */
export const SESSION_TONE_TEXT: Readonly<Record<SessionTone, keyof ColourTokens>> = Object.freeze({
  running: 'successText',
  'needs-you': 'warningText',
  limited: 'warningText',
  error: 'errorText',
  review: 'purpleText',
  idle: 'text3',
});

export const CONNECTION_TONE_COLOUR: Readonly<Record<RemoteTone, keyof ColourTokens>> = Object.freeze({
  neutral: 'text3',
  live: 'success',
  working: 'primary',
  warning: 'warning',
  error: 'error',
});
