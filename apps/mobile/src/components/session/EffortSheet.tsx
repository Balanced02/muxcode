// Reasoning effort, ultracode included (ARCHITECTURE §5.8 effort, DESIGN §6.1, @shared/effort).
//
// The level rows, then an Ultracode switch that is independent of them: ultracode runs at whatever level is picked, and a level
// never changes it. The two values the app stores travel the two channels the wire has — `session/controls` plans that
// (`effortOptions`, `ultracodeSwitch`, `effortPickSteps`, `ultracodeSwitchSteps`), which is where the rules are asserted too,
// since this runner does not render React Native.
//
// The levels offered are the ones the session's own model accepts (`supportedLevelsFor`), so the sheet never shows a level the
// CLI would silently downgrade — which on a phone would look like a control that did not take.

import { effortLabel, supportedLevelsFor } from '@shared/effort';
import { homeDefaultModel } from '@shared/modelNames';
import type { AccountModel, EffortLevel } from '@shared/models';
import { PROVIDER_CAPS, type AgentProvider } from '@shared/providers';

import { Switch, View } from 'react-native';

import { useTheme } from '../../theme/ThemeProvider';
import { alpha } from '../../theme/colour';
import { Text } from '../Text';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import { effortOptions, effortPickSteps, ultracodeSwitch, ultracodeSwitchSteps, type ControlState } from '../../session/controls';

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
  /** `LiveSessionState.ultracode.applied`: the ultracode the CLI reports, which beats the stored request when it is known. */
  appliedUltracode?: boolean;
  effortControl: ControlState;
  ultracodeControl: ControlState;
  onPickEffort(level: EffortLevel | null): Promise<void>;
  onSetUltracode(on: boolean): Promise<void>;
  onNotice(message: string): void;
  /** The agent the session runs on: a Grok or Copilot session's list has no Ultracode row (ARCHITECTURE §2e). Default Claude. */
  provider?: AgentProvider;
}

export function EffortSheet({
  open, onClose, models, model, effort, applied, ultracode, appliedUltracode, effortControl, ultracodeControl, onPickEffort,
  onSetUltracode, onNotice, provider,
}: EffortSheetProps) {
  const theme = useTheme();
  const state = {
    models, model, effort, applied, ultracode, appliedUltracode, effortControl, ultracodeControl, ...(provider ? { provider } : {}),
  };
  const options = effortOptions(state);
  const switchRow = ultracodeSwitch(state);
  const noLevels = supportedLevelsFor(models, model ?? (provider === 'grok' || provider === 'copilot' ? homeDefaultModel(models) : undefined)).length === 0;

  // The sheet closes on the press, so the calls run behind it — and a refusal from the Mac (a channel it made unreachable, a call it failed) comes
  // back as a notice on the session screen rather than as a row that quietly stayed where it was.
  const run = (steps: ReturnType<typeof effortPickSteps>) => {
    const apply = async () => {
      for (const step of steps) {
        if (step.kind === 'effort') await onPickEffort(step.level);
        else await onSetUltracode(step.on);
      }
    };
    apply().catch((e: unknown) => onNotice(e instanceof Error ? e.message : 'That did not take effect.'));
  };

  const pick = (level: EffortLevel | null) => run(effortPickSteps(level, { ultracode, appliedUltracode, ...(provider ? { provider } : {}) }));
  // The switch stays open: flipping it is not leaving the sheet.
  const flip = (on: boolean) => run(ultracodeSwitchSteps(on));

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
          : `How hard ${PROVIDER_CAPS[provider ?? 'claude'].name} thinks before it answers.`
      }
    >
      {!effortControl.enabled && effortControl.reason ? <CapabilityNote reason={effortControl.reason} /> : null}

      {options.map((option) => (
        <OptionRow
          key={option.choice ?? 'default'}
          title={option.label}
          description={option.description}
          selected={option.selected}
          {...(option.unavailable !== undefined ? { unavailable: option.unavailable } : {})}
          onPress={() => {
            onClose();
            pick(option.choice);
          }}
        />
      ))}

      {switchRow ? (
        <View
          style={{
            flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 14, paddingVertical: 12,
            borderWidth: 0.5, borderColor: theme.colours.border, borderRadius: theme.radii.card,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text variant="ui" tone={switchRow.unavailable !== undefined ? 'text3' : 'text'}>{switchRow.label}</Text>
            <Text variant="secondary" tone={switchRow.unavailable !== undefined ? 'text3' : 'text2'}>{switchRow.description}</Text>
            {switchRow.unavailable !== undefined ? <Text variant="meta" tone="warningText">{switchRow.unavailable}</Text> : null}
          </View>
          <Switch
            accessibilityLabel={switchRow.label}
            value={switchRow.on}
            disabled={switchRow.unavailable !== undefined}
            onValueChange={flip}
            trackColor={{ true: theme.colours.primary, false: alpha(theme.colours.text3, 40) }}
          />
        </View>
      ) : null}

      {noLevels ? (
        <Text variant="secondary">This model takes no effort setting, so there is nothing to choose.</Text>
      ) : null}
    </Sheet>
  );
}
