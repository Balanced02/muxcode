// Continue this session on another account, from the phone (DESIGN §6.3, docs/REMOTE.md §8 phase 5).
//
// This is the flow the whole app is for: an account hits its limit in the evening and the work should not have to wait for
// someone to walk to the Mac. Three steps, and the middle one is the point — **the preview is shown before anything moves**:
// what changes, what the Mac warns about, and, when the two accounts are in different organisations, a notice that has to be
// acknowledged before `continueOn` will accept it.
//
// The canvas draws those steps as two surfaces, and this file is the seam between them: the switcher is a bottom sheet over the
// transcript (s08, "Run this session with"), because picking an account is a passing choice; what follows is a screen of its
// own (s09, `HandoffScreen`), because restarting a session on another account is not.
//
// Every judgement here is the Mac's. `usage.rankFor` ranks the candidates and says why; `handoffPreview` computes the warnings,
// the organisation crossing and the recommended mode; `continueOn` refuses what should be refused. `src/session/switching.ts`
// turns that into the sheet's states, and this file renders them.

import { useCallback, useEffect, useReducer, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { MuxHandlers } from '@protocol/channels';
import { accountAvailability } from '@shared/accounts';
import type {
  Account, AccountUsageState, HandoffMode, HandoffPreview, RankedCandidate, SwitchPreview,
} from '@shared/models';

import { useTheme } from '../../theme';
import { Text } from '../Text';
import { AccountRow } from '../account/AccountRow';
import { HandoffScreen } from '../account/HandoffScreen';
import { CapabilityNote } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import type { ControlState } from '../../session/controls';
import {
  continuedLine, defaultMode, isHandoffPreview, modeUnavailable, switchFlow, switchRowReason, switchView, SWITCH_FLOW_START, SWITCH_FOOTNOTE,
  type SwitchStage,
} from '../../session/switching';

export interface SwitchSheetProps {
  open: boolean;
  onClose(): void;
  conversationId: string;
  api: MuxHandlers | null;
  accounts: readonly Account[];
  usage: readonly AccountUsageState[];
  /** The account the session runs on now. */
  fromAccountId?: string;
  /** `settings.confirmCrossOrgSwitch`. Only `false` turns the acknowledgement off (never for a change of provider). */
  confirmCrossOrgSwitch?: boolean;
  /** The Mac runs Grok sessions (RemoteCatalogue.grokSessions): a move to or from Grok is a choice then, summary only. */
  grokSessions?: boolean;
  /** The Mac runs Copilot sessions (RemoteCatalogue.copilotSessions). Absent is off, as grokSessions is. */
  copilotSessions?: boolean;
  /** The Mac runs Codex sessions (RemoteCatalogue.codexSessions). Absent is off, as grokSessions is. */
  codexSessions?: boolean;
  control: ControlState;
  onDone(message: string): void;
  onNotice(message: string): void;
  now: number;
}

export function SwitchSheet({
  open, onClose, conversationId, api, accounts, usage, fromAccountId, confirmCrossOrgSwitch, grokSessions = false, copilotSessions = false, codexSessions = false, control, onDone, onNotice, now,
}: SwitchSheetProps) {
  const theme = useTheme();
  // The stage and the notice's tick move together (switchFlow): picking a target and going Back start unticked, so an
  // acknowledgement left ticked for a previous target — the one thing in this flow that must never be sticky — never reaches the next.
  const [{ stage, acknowledged }, dispatch] = useReducer(switchFlow, SWITCH_FLOW_START);
  const [mode, setMode] = useState<HandoffMode>('full_history');
  const [modeTouched, setModeTouched] = useState(false);
  const [ranked, setRanked] = useState<readonly RankedCandidate[]>([]);

  // Fresh state every time the sheet opens.
  useEffect(() => {
    if (!open) return;
    dispatch({ type: 'open' });
    setMode('full_history');
    setModeTouched(false);
    if (!api) return;
    let live = true;
    api.usage.rankFor(conversationId).then(
      (list) => {
        if (live) setRanked(list);
      },
      () => {
        if (live) setRanked([]);       // a ranking that failed costs a hint, not the flow
      },
    );
    return () => {
      live = false;
    };
  }, [open, api, conversationId]);

  const choose = useCallback(
    async (toAccountId: string) => {
      if (!api) return;
      dispatch({ type: 'choose', toAccountId });
      try {
        // The richer call first: it is the one that carries the summary option and the recommendation. A plain `previewSwitch`
        // is the fallback, and the sheet degrades to two modes rather than to nothing.
        let preview: SwitchPreview | HandoffPreview;
        try {
          preview = await api.conversations.handoffPreview(conversationId, toAccountId);
        } catch {
          preview = await api.conversations.previewSwitch(conversationId, toAccountId);
        }
        dispatch({ type: 'previewed', toAccountId, preview });
        // The Mac's recommendation, never a way this target can't take; a pick made for another target is kept only if this one can.
        const ctx = { target: accounts.find((a) => a.id === toAccountId), from: accounts.find((a) => a.id === fromAccountId) };
        if (!modeTouched || modeUnavailable(mode, preview, ctx)) setMode(defaultMode(preview, ctx));
      } catch (e) {
        dispatch({ type: 'failed', toAccountId, message: messageOf(e) });
      }
    },
    [api, conversationId, modeTouched, mode, accounts, fromAccountId],
  );

  const toAccountId = stage.kind === 'idle' ? undefined : stage.toAccountId;
  const target = accounts.find((a) => a.id === toAccountId);
  const targetUsage = usage.find((u) => u.accountId === toAccountId);
  const from = accounts.find((a) => a.id === fromAccountId);
  const preview = stage.kind === 'ready' ? stage.preview : undefined;
  const view = preview
    ? switchView(
        preview,
        {
          ...(target ? { target } : {}),
          ...(targetUsage ? { targetUsage } : {}),
          ...(from ? { from } : {}),
          ...(confirmCrossOrgSwitch !== undefined ? { confirmCrossOrgSwitch } : {}),
          acknowledged,
          grokSessions,
          copilotSessions,
          codexSessions,
          now,
        },
        mode,
      )
    : undefined;

  const cont = useCallback(async () => {
    // The Mac refuses what the view blocks (a mode the target can't take, a missing tick): the phone never sends it.
    if (!api || !preview || stage.kind !== 'ready' || view?.blocker) return;
    const to = stage.toAccountId;
    dispatch({ type: 'continuing' });
    try {
      await api.conversations.continueOn(conversationId, to, {
        mode,
        ...(acknowledged ? { acknowledgeCrossOrg: true } : {}),
        // The package the owner just read, rather than one the Mac rebuilds after they close the sheet.
        ...(mode === 'summary' && isHandoffPreview(preview) ? { package: preview.package } : {}),
      });
      dispatch({ type: 'done', toAccountId: to });
      onClose();
      onDone(continuedLine(mode, target?.alias ?? 'the other account'));
    } catch (e) {
      dispatch({ type: 'refused', toAccountId: to, preview });
      onNotice(messageOf(e));
    }
  }, [api, preview, view?.blocker, stage, conversationId, mode, acknowledged, target, onClose, onDone, onNotice]);

  const candidates = accounts.filter((a) => a.id !== fromAccountId);

  return (
    <>
      {/* s08. Every account is listed, the current one included: it is filled, ticked and not pressable, because a list that
          hides the account you are on is a list you have to count your way through. */}
      <Sheet open={open && stage.kind === 'idle'} onClose={onClose} title="Run this session with">
        {!control.enabled && control.reason ? <CapabilityNote reason={control.reason} /> : null}

        <View style={styles.rows}>
          {accounts.map((a) => {
            const availability = accountAvailability(a, usage.find((u) => u.accountId === a.id), fromAccountId, now);
            const rank = ranked.find((r) => r.accountId === a.id);
            const current = a.id === fromAccountId;
            return (
              <AccountRow
                key={a.id}
                account={a}
                status={availability.label}
                current={current}
                // A Grok side without Grok sessions is no choice; a refusal, or a move that carries only a summary, gets a line.
                {...switchRowReason(a, { ...(from ? { from } : {}), current, ...(rank ? { rank } : {}), grokSessions, copilotSessions, codexSessions })}
                onPress={() => void choose(a.id)}
              />
            );
          })}
        </View>

        {candidates.length === 0 ? (
          <Text variant="secondary">There is only one account connected to MuxCode. Add another on your Mac.</Text>
        ) : null}

        <View style={[styles.rule, { backgroundColor: theme.colours.border }]} />
        <Text variant="secondary" tone="text3">
          {SWITCH_FOOTNOTE}
        </Text>
      </Sheet>

      {/* s09. The preview, the ways to continue and the organisation notice, on a screen of its own. */}
      <HandoffScreen
        open={open && stage.kind !== 'idle'}
        onBack={() => dispatch({ type: 'back' })}
        {...(from ? { from } : {})}
        {...(target ? { target } : {})}
        state={stageState(stage)}
        {...(stage.kind === 'failed' ? { failure: stage.message } : {})}
        onRetry={() => {
          if (toAccountId) void choose(toAccountId);
        }}
        {...(preview ? { preview } : {})}
        {...(view ? { view } : {})}
        mode={mode}
        onModeChange={(next) => {
          setMode(next);
          setModeTouched(true);
        }}
        acknowledged={acknowledged}
        onAcknowledge={(on) => dispatch({ type: 'acknowledge', on })}
        control={control}
        onContinue={() => void cont()}
      />
    </>
  );
}

/** `done` is the blink between `continueOn` returning and the sheet closing; it must not look like a screen you can still use. */
function stageState(stage: SwitchStage): 'loading' | 'failed' | 'ready' | 'continuing' {
  switch (stage.kind) {
    case 'failed':
      return 'failed';
    case 'ready':
      return 'ready';
    case 'continuing':
    case 'done':
      return 'continuing';
    default:
      return 'loading';
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Your Mac did not answer.';
}

const styles = StyleSheet.create({
  // 6, not the sheet's own 10: these rows are one list, and the canvas sets them nearly touching.
  rows: { gap: 6 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 2 },
});
