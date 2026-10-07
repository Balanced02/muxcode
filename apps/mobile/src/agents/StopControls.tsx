// The phone's Stop for background work (docs/REMOTE.md §7.1, DESIGN §6.17): the small "Stop" beside a monitor's state, the sheet that
// confirms it with a hold, the hook that sends it and keeps what came back, and the wall's "…" sheet's hook for its two holds
// (`useSheetStops`). The words and the rules are src/agents/stop.ts's.
//
// The confirmation belongs to the task it was opened for, not to the page under it: the pager stays mounted while it swipes, so a
// plain "open" flag would carry a "Stop agent?" over to the next agent and stop that one instead (the Mac's Office close-up keeps its
// confirmation the same way). And it cannot be dismissed while the call is in flight, so a refusal lands where the owner is looking
// rather than on a sheet that already went away. Those rules are `createStopFlow`'s and `createSheetStops`', where the tests reach them.

import CircleStop from 'lucide-react-native/icons/circle-stop';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { HoldToConfirm } from '../approvals/HoldToConfirm';
import { Button } from '../components/Button';
import { Sheet } from '../components/sheets/Sheet';
import { Text } from '../components/Text';
import type { ControlState } from '../session/controls';
import { useAccess, useRemoteStatus, useRemoteStore } from '../session/remote';
import { useTheme } from '../theme/ThemeProvider';
import {
  createSheetStops, createStopFlow, endedLine, stopChipState, stopConfirm, stopControl, type SheetStopsState, type StopAllModel,
  type StopFlowState, type StopTarget,
} from './stop';

/** Whether this phone may send a stop now: the one control every Stop on the wall and the monitor reads. */
export function useStopControl(now: number): ControlState {
  const access = useAccess();
  const status = useRemoteStatus();
  const connected = status.phase === 'connected';
  return useMemo(
    () => stopControl({
      connected, caps: access.caps, now,
      ...(access.capsUntil !== undefined ? { capsUntil: access.capsUntil } : {}), ...(access.policy ? { policy: access.policy } : {}),
    }),
    [connected, access, now],
  );
}

export interface StopTask extends StopFlowState {
  open(target: StopTarget): void;
  close(): void;
  confirm(): void;
}

const IDLE: StopFlowState = Object.freeze({ busy: false, sentAt: Object.freeze({}) });

/** One stop at a time per screen (`createStopFlow`): not optimistic — the tile changes when the stream says the task stopped. */
export function useStopTask(conversationId: string): StopTask {
  const store = useRemoteStore();
  const [state, setState] = useState<StopFlowState>(IDLE);
  const flow = useMemo(
    () => createStopFlow({ send: (taskId) => store.api()?.conversations.stopBackgroundTask(conversationId, taskId) ?? null, onChange: setState }),
    [store, conversationId],
  );
  return { ...state, open: flow.open, close: flow.close, confirm: () => void flow.confirm() };
}

export interface SheetStopsHook extends SheetStopsState {
  open(): void;
  /** Whether it closed: never while a call is in flight. */
  close(): boolean;
  stopWorkflow(target: StopTarget): void;
  stopAll(model: StopAllModel): void;
}

const SHEET_IDLE: SheetStopsState = Object.freeze({ shown: false });

/** The wall's "…" sheet and its two holds (`createSheetStops`): one call at a time, and a refusal kept under the hold that asked. */
export function useSheetStops(conversationId: string): SheetStopsHook {
  const store = useRemoteStore();
  const [state, setState] = useState<SheetStopsState>(SHEET_IDLE);
  const stops = useMemo(
    () => createSheetStops({
      stopper: () => {
        const api = store.api();
        return api ? (taskId: string) => api.conversations.stopBackgroundTask(conversationId, taskId) : null;
      },
      onChange: setState,
    }),
    [store, conversationId],
  );
  return {
    ...state,
    open: stops.open,
    close: stops.close,
    stopWorkflow: (target) => void stops.stopWorkflow(target),
    stopAll: (model) => void stops.stopAll(model),
  };
}

/**
 * The confirmation: what stopping does, in the Mac's words, then "Keep it running" and a hold — never a tap, as the workflow's Stop
 * always was. `ended` is the task finishing by itself under the open sheet: the hold goes off and says so.
 */
export function StopSheet({ stop, control, ended }: { stop: StopTask; control: ControlState; ended: boolean }) {
  const t = stop.target;
  const words = t ? stopConfirm(t) : undefined;
  return (
    <Sheet
      open={!!t}
      onClose={stop.close}
      title={words?.title ?? 'Stop'}
      footer={
        <>
          <Button label="Keep it running" variant="ghost" disabled={stop.busy} onPress={stop.close} />
          <HoldToConfirm
            label={stop.busy ? 'Stopping…' : (words?.holdLabel ?? 'Hold to stop it')}
            holdingLabel="Keep holding to stop…"
            block
            busy={stop.busy}
            disabled={!control.enabled || ended}
            onConfirm={stop.confirm}
          />
        </>
      }
    >
      {words ? <Text variant="secondary">{words.body}</Text> : null}
      {t && ended ? <Text variant="meta">{endedLine(t)}</Text> : null}
      {!control.enabled && control.reason ? <Text variant="meta">{control.reason}</Text> : null}
      {stop.problem ? <Text variant="secondary" tone="warningText">{stop.problem}</Text> : null}
    </Sheet>
  );
}

/**
 * "Stop" beside a monitor's state pill (DESIGN §6.17), the Mac's monitor header Stop at phone size: 26 pt drawn, 44 pt to the thumb.
 * Drawn dimmed when the phone may not stop it — still pressable, because the sheet it opens says why (REMOTE.md §9).
 */
export function StopChip({ label, name, stopping, control, onPress }: {
  label: string;
  /** What it stops, for VoiceOver: "Stop Survey the berths". */
  name: string;
  /** The Mac took the stop and the stream has not said Stopped yet. */
  stopping: boolean;
  control: ControlState;
  onPress(): void;
}) {
  const theme = useTheme();
  const off = !control.enabled;
  // `disabled` only while stopping (stopChipState): a `disabled={false}` would overwrite the dimmed state VoiceOver should hear.
  const chip = stopChipState(stopping, control);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={stopping ? `Stopping ${name}` : `${label} ${name}`}
      accessibilityState={chip.accessibilityState}
      {...(off && control.reason ? { accessibilityHint: control.reason } : {})}
      {...(chip.disabled ? { disabled: true } : {})}
      onPress={onPress}
      hitSlop={{ top: 9, bottom: 9, left: 8, right: 8 }}
      style={({ pressed }) => [
        styles.chip,
        {
          borderColor: theme.colours.border,
          borderRadius: theme.radii.chip,
          backgroundColor: pressed ? theme.colours.errorSoft : theme.colours.surface2,
          opacity: chip.dimmed ? 0.55 : 1,
        },
      ]}
    >
      <CircleStop size={12} strokeWidth={2.2} color={theme.colours.errorText} />
      <Text variant="buttonSmall" tone="errorText" numberOfLines={1} style={styles.chipText}>{stopping ? 'Stopping…' : label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 26, paddingHorizontal: 9, borderWidth: StyleSheet.hairlineWidth },
  chipText: { fontSize: 12 },
});
