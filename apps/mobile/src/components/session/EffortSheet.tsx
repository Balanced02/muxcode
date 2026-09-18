// Reasoning effort, and ultracode (ARCHITECTURE §5.8 effort, @shared/effort).
//
// The two share a sheet because they are one decision: ultracode *is* xhigh effort plus standing workflow orchestration, so a
// model that cannot do xhigh cannot do ultracode either. `supportsUltracode` is the shared check, not a phone-side guess.
//
// The levels offered are the ones the session's own model accepts (`supportedLevelsFor`), so the sheet never shows a level the
// CLI would silently downgrade — which on a phone would look like a control that did not take.

import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';

import {
  DEFAULT_MODEL_VALUE, effortDescription, effortLabel, findModelInfo, supportedLevelsFor, supportsUltracode,
} from '@shared/effort';
import type { AccountModel, EffortLevel } from '@shared/models';

import { useTheme } from '../../theme';
import { Text } from '../Text';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import type { ControlState } from '../../session/controls';

export interface EffortSheetProps {
  open: boolean;
  onClose(): void;
  /** The account's model list, for which levels this session's model accepts. */
  models?: readonly AccountModel[];
  model?: string;
  /** `Conversation.effort`: the level the owner asked for. null/undefined = the model's default. */
  effort?: EffortLevel | null;
  /** `LiveSessionState.effort.applied`: what the CLI says it actually sends, after org caps and model downgrades. */
  applied?: EffortLevel | null;
  ultracode?: boolean;
  effortControl: ControlState;
  ultracodeControl: ControlState;
  onPickEffort(level: EffortLevel | null): Promise<void>;
  onSetUltracode(on: boolean): Promise<void>;
  onNotice(message: string): void;
}

export function EffortSheet({
  open, onClose, models, model, effort, applied, ultracode, effortControl, ultracodeControl, onPickEffort, onSetUltracode, onNotice,
}: EffortSheetProps) {
  const theme = useTheme();
  const [saving, setSaving] = useState(false);
  const levels = supportedLevelsFor(models, model);
  const row = findModelInfo(models, model ?? DEFAULT_MODEL_VALUE);
  const ultracodeCapable = supportsUltracode(row);

  const run = (work: () => Promise<void>) => {
    setSaving(true);
    work()
      .catch((e: unknown) => onNotice(e instanceof Error ? e.message : 'That did not take effect.'))
      .finally(() => setSaving(false));
  };

  // `Conversation.effort` is what was asked for; `LiveSessionState.effort.applied` is what the CLI says it actually sends after
  // model downgrades and organisation caps. `undefined` and `null` both mean "the model's default", so they are normalised
  // before the comparison — otherwise a session with no effort set would claim a difference every time the sheet opened.
  const lowered = applied !== undefined && applied !== (effort ?? null);

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Thinking"
      subtitle={
        lowered
          ? `Your Mac reports this session is actually sending ${applied ? effortLabel(applied) : "the model's default"}.`
          : 'How hard Claude thinks before it answers.'
      }
    >
      {!effortControl.enabled && effortControl.reason ? <CapabilityNote reason={effortControl.reason} /> : null}

      <OptionRow
        title="Model default"
        description="Send no effort setting and let the model decide."
        selected={effort === null || effort === undefined}
        {...(effortControl.enabled ? {} : { unavailable: effortControl.reason ?? 'Not available from this phone.' })}
        onPress={() => {
          onClose();
          run(() => onPickEffort(null));
        }}
      />
      {levels.length === 0 ? (
        <Text variant="secondary">This model takes no effort setting, so there is nothing to choose.</Text>
      ) : (
        levels.map((level) => (
          <OptionRow
            key={level}
            title={effortLabel(level)}
            description={effortDescription(level)}
            selected={effort === level}
            {...(effortControl.enabled ? {} : { unavailable: effortControl.reason ?? 'Not available from this phone.' })}
            onPress={() => {
              onClose();
              run(() => onPickEffort(level));
            }}
          />
        ))
      )}

      <View style={[styles.ultracode, { borderTopColor: theme.colours.border }]}>
        <View style={styles.ultracodeBody}>
          <Text variant="ui">Ultracode</Text>
          <Text variant="secondary">
            {ultracodeCapable
              ? 'Extra-high effort with standing workflow orchestration. Slower, and it uses the most allowance.'
              : "This session's model cannot do extra-high effort, so ultracode is not available for it."}
          </Text>
        </View>
        <Switch
          value={!!ultracode}
          disabled={!ultracodeCapable || !ultracodeControl.enabled || saving}
          onValueChange={(on) => run(() => onSetUltracode(on))}
          accessibilityLabel="Ultracode"
          {...(ultracodeControl.enabled ? {} : { accessibilityHint: ultracodeControl.reason })}
          trackColor={{ true: theme.colours.primary, false: theme.colours.surface3 }}
        />
      </View>
      {!ultracodeControl.enabled && ultracodeControl.reason ? <CapabilityNote reason={ultracodeControl.reason} /> : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  ultracode: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 14, marginTop: 4, borderTopWidth: StyleSheet.hairlineWidth },
  ultracodeBody: { flex: 1, minWidth: 0, gap: 2 },
});
