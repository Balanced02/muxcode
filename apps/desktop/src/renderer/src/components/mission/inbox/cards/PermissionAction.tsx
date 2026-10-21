// The permission / plan card in the inbox (DESIGN §6.8 Inbox): the session's own PermissionCard, answered with a / ⇧A / d instead of
// ↵ / esc. Decisions come from permissionDecisions.ts (what PermissionPrompt sends, byte for byte) and go through the inbox's
// submitDecision; busy + busyRef stop a double answer exactly as PermissionPrompt does. A request Claude Code marks default_to_no
// (TF 5.5) is approved by a click only: no key, and the handle refuses an approving action should a binding ever reach it.

import { ArrowDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ComputerLevel } from '@shared/computer';
import type { PermissionDecision } from '../../../../state/sessionStore';
import { PermissionCard } from '../../../session/PermissionCard';
import { useSessionChat } from '../../../session/chat/SessionContext';
import {
  APPROVE_ASK, APPROVE_AUTO_ACCEPT, allowDecision, alwaysAllowDecision, alwaysAllowLabel, computerAllowDecision, computerInitialLevel, denyDecision,
  keepPlanningDecision,
} from '../../../session/permissionDecisions';
import type { ClearedVerb } from '@shared/inbox/cleared';
import { requestRecord } from '../inboxActions';
import { useInbox } from '../inboxContext';
import { glyphFor } from '../inboxKeys';
import type { InboxItem } from '@shared/inbox/model';
import { oneKeyApprove } from '@shared/permissionRequest';

export function alwaysVerb(label: string | undefined): ClearedVerb {
  return label && /for this session$/.test(label) ? 'Allowed for this session' : 'Always allowed';
}

export function PermissionAction({ item, planText, note, onNoteUsed, nextTitle }: {
  item: InboxItem;
  planText: string;
  /** The feedback typed in the reply box: "keep planning" sends it. */
  note: string;
  onNoteUsed(): void;
  /** Where a decision moves to ("then the next item"). */
  nextTitle?: string;
}) {
  const inbox = useInbox();
  const request = item.request!;
  // The agent the session runs on (InboxDetail's context): a Grok card asks about Grok, and says its deny ends the turn.
  const provider = useSessionChat().providerAt?.() ?? 'claude';
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const decide = async (decision: PermissionDecision, verb: ClearedVerb): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await inbox.submitDecision(item, decision, requestRecord(item, verb));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const keepPlanning = async () => {
    const feedback = note;
    await decide(keepPlanningDecision(feedback), 'Kept planning');
    if (feedback.trim()) onNoteUsed();
  };

  // A computer card (plan §6.2): `a` allows the level its radio shows, never a plain allow.
  const [picked, setPicked] = useState<{ requestId: string; level: ComputerLevel }>();
  const computerLevel = request.computer
    ? (picked?.requestId === request.requestId ? picked.level : computerInitialLevel(request))
    : undefined;

  const latest = useRef({ decide, keepPlanning, computerLevel });
  latest.current = { decide, keepPlanning, computerLevel };
  const { registerHandle } = inbox;
  useEffect(() => {
    registerHandle({
      run(action) {
        const { decide: d, keepPlanning: kp, computerLevel: level } = latest.current;
        const label = alwaysAllowLabel(request);
        if (request.computer) {
          if (action === 'allow' && level) void d(computerAllowDecision(request, level), 'Allowed');
          else if (action === 'deny') void d(denyDecision(), 'Denied');
          else return false;
          return true;
        }
        // The keys never bind these for a default_to_no request (keyMapFor); this is the second line.
        if (!oneKeyApprove(request) && (action === 'allow' || action === 'alwaysAllow' || action === 'approveAuto' || action === 'approveAsk')) return false;
        switch (action) {
          case 'allow': void d(allowDecision(), 'Allowed'); return true;
          case 'alwaysAllow': {
            const always = alwaysAllowDecision(request);
            if (!always) return false;
            void d(always, alwaysVerb(label));
            return true;
          }
          case 'deny': void d(denyDecision(), 'Denied'); return true;
          case 'approveAuto': void d(APPROVE_AUTO_ACCEPT, 'Approved plan'); return true;
          case 'approveAsk': void d(APPROVE_ASK, 'Approved plan'); return true;
          case 'keepPlanning': void kp(); return true;
          default: return false;
        }
      },
    });
    return () => registerHandle(null);
  }, [registerHandle, request]);

  const isPlan = item.kind === 'plan';
  const keys = {
    allow: oneKeyApprove(request) ? (glyphFor(inbox.bindings, isPlan ? 'approveAuto' : 'allow') ?? 'a') : undefined,
    always: glyphFor(inbox.bindings, 'alwaysAllow'),
    deny: glyphFor(inbox.bindings, 'deny') ?? 'd',
    approveAsk: glyphFor(inbox.bindings, 'approveAsk'),
    keepPlanning: glyphFor(inbox.bindings, 'keepPlanning'),
  };
  return (
    <PermissionCard
      request={request}
      waiting={item.waiting}
      busy={busy}
      cwd={item.summary.conversation.cwd}
      planText={planText}
      variant="inbox"
      keys={keys}
      diffMaxHeight={360}
      conversationId={item.summary.conversation.id}
      provider={provider}
      computerLevel={computerLevel}
      onComputerLevel={(level) => setPicked({ requestId: request.requestId, level })}
      onDecide={(d) => {
        const verb: ClearedVerb = d.behavior === 'deny' ? 'Denied' : isPlan ? 'Approved plan'
          : request.computer ? 'Allowed'
          : 'updatedPermissions' in d && d.updatedPermissions ? alwaysVerb(alwaysAllowLabel(request)) : 'Allowed';
        void decide(d, verb);
      }}
      onKeepPlanning={() => void keepPlanning()}
      aside={nextTitle !== undefined ? (
        <>
          <ArrowDown size={12} aria-hidden />
          {nextTitle ? 'then the next item' : "then you're done"}
        </>
      ) : undefined}
    />
  );
}
