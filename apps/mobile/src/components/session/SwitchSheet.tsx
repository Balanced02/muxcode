// Continue this session on another account, from the phone (DESIGN §6.3, docs/REMOTE.md §8 phase 5).
//
// This is the flow the whole app is for: an account hits its limit in the evening and the work should not have to wait for
// someone to walk to the Mac. Three steps, and the middle one is the point — **the preview is shown before anything moves**:
// what changes, what the Mac warns about, and, when the two accounts are in different organisations, a notice that has to be
// acknowledged before `continueOn` will accept it.
//
// Every judgement here is the Mac's. `usage.rankFor` ranks the candidates and says why; `handoffPreview` computes the warnings,
// the organisation crossing and the recommended mode; `continueOn` refuses what should be refused. `src/session/switching.ts`
// turns that into the sheet's four states, and this file renders them.

import Check from 'lucide-react-native/icons/check';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import type { MuxHandlers } from '@protocol/channels';
import { accountAvailability } from '@shared/accounts';
import type {
  Account, AccountUsageState, HandoffMode, HandoffPreview, RankedCandidate, SwitchPreview,
} from '@shared/models';

import { alpha } from '../../theme/colour';
import { useTheme } from '../../theme';
import { AccountBadge } from '../AccountBadge';
import { Text } from '../Text';
import { Button } from '../Button';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import type { ControlState } from '../../session/controls';
import { continuedLine, isHandoffPreview, switchView, type SwitchStage } from '../../session/switching';

export interface SwitchSheetProps {
  open: boolean;
  onClose(): void;
  conversationId: string;
  api: MuxHandlers | null;
  accounts: readonly Account[];
  usage: readonly AccountUsageState[];
  /** The account the session runs on now. */
  fromAccountId?: string;
  /** `settings.confirmCrossOrgSwitch`. Only `false` turns the acknowledgement off. */
  confirmCrossOrgSwitch?: boolean;
  control: ControlState;
  onDone(message: string): void;
  onNotice(message: string): void;
  now: number;
}

export function SwitchSheet({
  open, onClose, conversationId, api, accounts, usage, fromAccountId, confirmCrossOrgSwitch, control, onDone, onNotice, now,
}: SwitchSheetProps) {
  const theme = useTheme();
  const [stage, setStage] = useState<SwitchStage>({ kind: 'idle' });
  const [mode, setMode] = useState<HandoffMode>('full_history');
  const [modeTouched, setModeTouched] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [ranked, setRanked] = useState<readonly RankedCandidate[]>([]);

  // Fresh state every time the sheet opens: an acknowledgement left ticked from a previous target would be the one thing in
  // this flow that must never be sticky.
  useEffect(() => {
    if (!open) return;
    setStage({ kind: 'idle' });
    setMode('full_history');
    setModeTouched(false);
    setAcknowledged(false);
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
      setStage({ kind: 'loading', toAccountId });
      try {
        // The richer call first: it is the one that carries the summary option and the recommendation. A plain `previewSwitch`
        // is the fallback, and the sheet degrades to two modes rather than to nothing.
        let preview: SwitchPreview | HandoffPreview;
        try {
          preview = await api.conversations.handoffPreview(conversationId, toAccountId);
        } catch {
          preview = await api.conversations.previewSwitch(conversationId, toAccountId);
        }
        setStage({ kind: 'ready', toAccountId, preview });
        if (!modeTouched) setMode(isHandoffPreview(preview) ? preview.recommendedMode : 'full_history');
      } catch (e) {
        setStage({ kind: 'failed', toAccountId, message: messageOf(e) });
      }
    },
    [api, conversationId, modeTouched],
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
          now,
        },
        mode,
      )
    : undefined;

  const cont = useCallback(async () => {
    if (!api || !preview || stage.kind !== 'ready') return;
    const to = stage.toAccountId;
    setStage({ kind: 'continuing', toAccountId: to });
    try {
      await api.conversations.continueOn(conversationId, to, {
        mode,
        ...(acknowledged ? { acknowledgeCrossOrg: true } : {}),
        // The package the owner just read, rather than one the Mac rebuilds after they close the sheet.
        ...(mode === 'summary' && isHandoffPreview(preview) ? { package: preview.package } : {}),
      });
      setStage({ kind: 'done', toAccountId: to });
      onClose();
      onDone(continuedLine(mode, target?.alias ?? 'the other account'));
    } catch (e) {
      setStage({ kind: 'ready', toAccountId: to, preview });
      onNotice(messageOf(e));
    }
  }, [api, preview, stage, conversationId, mode, acknowledged, target, onClose, onDone, onNotice]);

  const candidates = accounts.filter((a) => a.id !== fromAccountId);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={stage.kind === 'idle' ? 'Continue on another account' : `Continue on ${target?.alias ?? 'another account'}`}
      subtitle={
        stage.kind === 'idle'
          ? 'The session keeps its project and its working tree; only the account running it changes.'
          : undefined
      }
      footer={
        view ? (
          <>
            <Button label="Back" variant="ghost" onPress={() => setStage({ kind: 'idle' })} />
            <Button
              label="Continue"
              variant="primary"
              block
              busy={stage.kind === 'continuing'}
              disabled={view.blocker !== null || !control.enabled}
              {...(view.blocker ? { disabledReason: view.blocker } : control.reason ? { disabledReason: control.reason } : {})}
              onPress={() => void cont()}
            />
          </>
        ) : undefined
      }
    >
      {!control.enabled && control.reason ? <CapabilityNote reason={control.reason} /> : null}

      {stage.kind === 'idle' ? (
        candidates.length === 0 ? (
          <Text variant="secondary">There is only one account connected to MuxCode. Add another on your Mac.</Text>
        ) : (
          candidates.map((a) => {
            const availability = accountAvailability(a, usage.find((u) => u.accountId === a.id), fromAccountId, now);
            const rank = ranked.find((r) => r.accountId === a.id);
            return (
              <OptionRow
                key={a.id}
                role="button"
                title={a.alias}
                description={rank?.reason ?? availability.label}
                {...(rank?.eligible === false ? { badge: 'Not ready' } : {})}
                leading={<AccountBadge account={a} size={24} />}
                onPress={() => void choose(a.id)}
              />
            );
          })
        )
      ) : stage.kind === 'loading' ? (
        <Text variant="secondary">Working out what changes…</Text>
      ) : stage.kind === 'failed' ? (
        <>
          <Text variant="secondary" tone="errorText">
            {stage.message}
          </Text>
          <Button label="Back" variant="secondary" onPress={() => setStage({ kind: 'idle' })} />
        </>
      ) : preview && view ? (
        <>
          {view.modes.map((o) => (
            <OptionRow
              key={o.value}
              title={o.title}
              description={o.description}
              selected={mode === o.value}
              {...(o.recommended ? { badge: 'Recommended' } : {})}
              onPress={() => {
                setMode(o.value);
                setModeTouched(true);
              }}
            />
          ))}

          {preview.configDiffs.length > 0 ? (
            <View style={styles.block}>
              <Text variant="section">What changes</Text>
              {preview.configDiffs.map((line) => (
                <Text key={line} variant="secondary">
                  {`· ${line}`}
                </Text>
              ))}
            </View>
          ) : null}

          {view.warnings.length > 0 ? (
            <View style={styles.block}>
              <Text variant="section">Worth knowing</Text>
              {view.warnings.map((line) => (
                <Text key={line} variant="secondary" tone="warningText">
                  {`· ${line}`}
                </Text>
              ))}
            </View>
          ) : null}

          {view.needsAck ? (
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: acknowledged }}
              accessibilityLabel={view.ackLabel}
              accessibilityHint={view.ackDetail}
              onPress={() => setAcknowledged((v) => !v)}
              style={[styles.ack, { backgroundColor: alpha(theme.colours.warning, 8), borderColor: alpha(theme.colours.warning, 30), borderRadius: theme.radii.control }]}
            >
              <View
                style={[
                  styles.box,
                  {
                    borderColor: acknowledged ? theme.colours.primary : theme.colours.borderStrong,
                    backgroundColor: acknowledged ? theme.colours.primary : 'transparent',
                    borderRadius: 4,
                  },
                ]}
              >
                {acknowledged ? <Check size={11} color={theme.colours.onPrimary} /> : null}
              </View>
              <View style={styles.ackBody}>
                <Text variant="ui" tone="warningText">
                  {view.ackLabel}
                </Text>
                <Text variant="meta">{view.ackDetail}</Text>
              </View>
            </Pressable>
          ) : null}

          {view.blocker ? (
            <Text variant="meta" tone="warningText">
              {view.blocker}
            </Text>
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}

function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Your Mac did not answer.';
}

const styles = StyleSheet.create({
  block: { gap: 4, paddingTop: 6 },
  ack: { flexDirection: 'row', gap: 10, padding: 12, borderWidth: StyleSheet.hairlineWidth },
  box: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, marginTop: 1 },
  ackBody: { flex: 1, minWidth: 0, gap: 3 },
});
