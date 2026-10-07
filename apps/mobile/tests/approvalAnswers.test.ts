// Sending an answer, and being honest about what happened to it.
//
// Every branch of `sendAnswer` ends in a sentence, and the sentences are the point: "nothing was sent" and "it may have arrived"
// are different facts about the same failed tap, and a card that blurred them would make the owner answer twice.

import { describe, expect, it, vi } from 'vitest';

import { RemoteError, type RemoteErrorCode } from '@protocol/frames';
import { capMessage, noCaps } from '@protocol/policy';
import { ALWAYS_ALLOW_SUPPRESSED_MESSAGE, PERMISSION_UPDATE_MISMATCH } from '@shared/permissions';

import { sendAnswer, type AnswerApi } from '@mobile/approvals/answer';
import { DANGER_NOTE, gatePrompt } from '@mobile/approvals/danger';
import { allowDecision, denyDecision, planDecision } from '@mobile/approvals/decisions';
import { answerProblem, gateProblem, notConnectedProblem } from '@mobile/approvals/errors';
import type { BiometricGate, GateVerdict } from '@mobile/auth/gate';

const RULE = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'projectSettings' };
const ALWAYS_ALLOW = { behavior: 'allow' as const, updatedPermissions: [RULE] };
const PLAN = { requestId: 'r1', toolUseId: 'tu1', toolName: 'ExitPlanMode', input: {}, suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] };

const NOW = 1_700_000_000_000;
const ARMED = { caps: { ...noCaps(), rules: true }, capsUntil: NOW + 60_000 };
const BARE = { caps: noCaps() };

function fakeGate(verdict: GateVerdict = { ok: true, how: 'checked' }): BiometricGate & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async require(prompt) {
      calls.push(prompt);
      return verdict;
    },
    freshUntil: () => undefined,
    forget: () => {},
  };
}

function fakeApi(): AnswerApi & { sent: unknown[][] } {
  const sent: unknown[][] = [];
  return {
    sent,
    conversations: {
      async respondPermission(conversationId, requestId, decision) {
        sent.push([conversationId, requestId, decision]);
      },
    },
  };
}

const input = { conversationId: 'c1', requestId: 'r1', device: BARE };

describe('sendAnswer', () => {
  it('sends a plain allow without asking for a face', async () => {
    const api = fakeApi();
    const gate = fakeGate();
    const outcome = await sendAnswer({ api: () => api, gate, now: () => NOW }, { ...input, decision: allowDecision() });
    expect(outcome).toEqual({ ok: true });
    expect(gate.calls).toEqual([]);
    expect(api.sent).toEqual([['c1', 'r1', { behavior: 'allow' }]]);
  });

  it('asks for a face before an answer that carries a rule, and sends it once it passes', async () => {
    const api = fakeApi();
    const gate = fakeGate();
    const outcome = await sendAnswer(
      { api: () => api, gate, now: () => NOW },
      { ...input, device: ARMED, decision: ALWAYS_ALLOW, prompt: 'Confirm it is you.' },
    );
    expect(outcome).toEqual({ ok: true });
    expect(gate.calls).toEqual(['Confirm it is you.']);
    expect(api.sent).toHaveLength(1);
  });

  it('refuses a rule this phone may not write before anything is asked or sent, in the Mac’s own words', async () => {
    const api = fakeApi();
    const gate = fakeGate();
    const outcome = await sendAnswer({ api: () => api, gate, now: () => NOW }, { ...input, decision: ALWAYS_ALLOW, prompt: 'Confirm it is you.' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problem.title).toBe('Not allowed from this phone');
    expect(outcome.problem.detail).toContain(capMessage('rules'));
    expect(outcome.problem.detail).toContain('Nothing was sent');
    expect(gate.calls).toEqual([]);
    expect(api.sent).toEqual([]);
  });

  it('treats a capability that lapsed while the card was open exactly the same way', async () => {
    const api = fakeApi();
    const expired = { caps: { ...noCaps(), rules: true }, capsUntil: NOW - 1 };
    const outcome = await sendAnswer({ api: () => api, gate: fakeGate(), now: () => NOW }, { ...input, device: expired, decision: ALWAYS_ALLOW });
    expect(outcome.ok).toBe(false);
    expect(api.sent).toEqual([]);
  });

  it('asks for a face before a plain allow held for a default_to_no request (TF 5.5), naming why', async () => {
    const api = fakeApi();
    const gate = fakeGate();
    const outcome = await sendAnswer({ api: () => api, gate, now: () => NOW }, { ...input, decision: allowDecision(), prompt: gatePrompt('deliberate', 'Artifact') });
    expect(outcome).toEqual({ ok: true });
    expect(gate.calls).toEqual([`${DANGER_NOTE.deliberate} Confirm it is you.`]);
    expect(api.sent).toEqual([['c1', 'r1', { behavior: 'allow' }]]);
  });

  it('lets a plan answer through without the rules capability: it is session-scoped', async () => {
    const api = fakeApi();
    const outcome = await sendAnswer({ api: () => api, gate: fakeGate(), now: () => NOW }, { ...input, decision: planDecision(PLAN, 'auto'), prompt: 'Confirm.' });
    expect(outcome).toEqual({ ok: true });
    expect(api.sent).toHaveLength(1);
  });

  it('sends nothing when the owner cancels the prompt', async () => {
    const api = fakeApi();
    const outcome = await sendAnswer(
      { api: () => api, gate: fakeGate({ ok: false, how: 'cancelled' }), now: () => NOW },
      { ...input, decision: allowDecision(), prompt: 'Confirm.' },
    );
    expect(outcome).toEqual({ ok: false, problem: gateProblem({ ok: false, how: 'cancelled' }) });
    expect(api.sent).toEqual([]);
  });

  it('still answers on a phone with nothing enrolled, and passes the note on to be said out loud', async () => {
    const api = fakeApi();
    const outcome = await sendAnswer(
      { api: () => api, gate: fakeGate({ ok: true, how: 'unavailable', note: 'no passcode here' }), now: () => NOW },
      { ...input, decision: allowDecision(), prompt: 'Confirm.' },
    );
    expect(outcome).toEqual({ ok: true, note: 'no passcode here' });
    expect(api.sent).toHaveLength(1);
  });

  it('says so when the socket has gone, rather than failing with the Mac’s vocabulary', async () => {
    const outcome = await sendAnswer({ api: () => null, gate: fakeGate(), now: () => NOW }, { ...input, decision: denyDecision() });
    expect(outcome).toEqual({ ok: false, problem: notConnectedProblem() });
  });

  it('reads the socket only after the sheet closes: a connection can go while a face is being read', async () => {
    let live: AnswerApi | null = fakeApi();
    const gate: BiometricGate = {
      async require() {
        live = null;
        return { ok: true, how: 'checked' };
      },
      freshUntil: () => undefined,
      forget: () => {},
    };
    const outcome = await sendAnswer({ api: () => live, gate, now: () => NOW }, { ...input, decision: allowDecision(), prompt: 'Confirm.' });
    expect(outcome).toEqual({ ok: false, problem: notConnectedProblem() });
  });

  it('turns a request the Mac has already answered into its own sentence, and marks it gone', async () => {
    const api = fakeApi();
    api.conversations.respondPermission = vi.fn(async () => {
      throw new RemoteError('HANDLER_ERROR', 'No pending permission request r1');
    });
    const outcome = await sendAnswer({ api: () => api, gate: fakeGate(), now: () => NOW }, { ...input, decision: allowDecision() });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.problem.title).toBe('Already answered at your Mac');
    expect(outcome.problem.gone).toBe(true);
  });
});

describe('answerProblem', () => {
  const problem = (code: RemoteErrorCode, message = 'because') => answerProblem(new RemoteError(code, message));

  it('gives a dropped socket and a timeout different sentences, because they are different facts', () => {
    expect(problem('CANCELLED').detail).toContain('Nothing was sent');
    expect(problem('CANCELLED').retry).toBe(true);
    const timeout = problem('TIMEOUT');
    expect(timeout.detail).toContain('may or may not have arrived');
    expect(timeout.retry).toBe(true);
  });

  it('passes a capability refusal through in the Mac’s words, and says the card is untouched', () => {
    const needsCap = answerProblem(new RemoteError('NEEDS_CAP', capMessage('rules')), { sensitive: true });
    expect(needsCap.title).toBe('Not allowed from this phone');
    expect(needsCap.detail).toContain(capMessage('rules'));
    expect(needsCap.detail).toContain('Deny, and a plain Allow, still work');
    expect(needsCap.gone).toBeUndefined();
  });

  it('names the session ending under the answer', () => {
    const gone = problem('HANDLER_ERROR', 'The session is not running');
    expect(gone.title).toBe('The session is no longer running');
    expect(gone.gone).toBe(true);
  });

  it('explains a rejected rule rather than offering the same button again', () => {
    const mismatch = problem('HANDLER_ERROR', PERMISSION_UPDATE_MISMATCH);
    expect(mismatch.detail).toContain('only accepts the choices Claude itself offered');
    expect(mismatch.retry).toBe(false);
    // A request Claude Code asks about every time (TF 5.5): the Mac's own sentence, and no retry.
    const suppressed = problem('HANDLER_ERROR', ALWAYS_ALLOW_SUPPRESSED_MESSAGE);
    expect(suppressed.detail).toBe(`${ALWAYS_ALLOW_SUPPRESSED_MESSAGE} Allow and Deny still work.`);
    expect(suppressed.retry).toBe(false);
  });

  it('says a policy refusal and an old Mac apart', () => {
    expect(problem('REMOTE_DENIED').title).toBe('Only at your Mac');
    expect(problem('UNKNOWN_CHANNEL').detail).toContain('older than this phone');
    expect(problem('RATE_LIMITED').retry).toBe(true);
    expect(problem('TOO_BUSY').retry).toBe(true);
  });

  it('falls back to a plain error’s message without pretending to know more', () => {
    expect(answerProblem(new Error('disk on fire')).detail).toBe('disk on fire');
    expect(answerProblem({}).detail).toContain('did not say why');
  });
});
