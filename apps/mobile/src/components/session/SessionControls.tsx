// The session's settings, as a row of chips above the composer (DESIGN §4: the composer's own chips).
//
// Each chip shows the current value and opens a sheet. A chip whose channel this phone may not call keeps its value — the owner
// still wants to *know* which model a session is on — and wears a small lock instead of vanishing, with the Mac's own sentence
// as its accessibility hint (docs/REMOTE.md §9).

import Brain from 'lucide-react-native/icons/brain';
import Cpu from 'lucide-react-native/icons/cpu';
import Lock from 'lucide-react-native/icons/lock';
import Shield from 'lucide-react-native/icons/shield';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { MODE_META } from '@shared/permissionModes';
import type { AccountModel, EffortLevel, PermissionMode } from '@shared/models';
import { effectiveModeFor, type AgentProvider } from '@shared/providers';

import { useTheme } from '../../theme';
import { Text } from '../Text';
import { effortChipLabel, modelChipLabel, type ControlState, type SessionControls as Controls } from '../../session/controls';

export interface SessionControlsProps {
  controls: Controls;
  models?: readonly AccountModel[];
  /** `LiveSessionState.model ?? Conversation.model`: what the effort choices are read against. */
  model?: string;
  /** `Conversation.model` and `LiveSessionState.model`, which the chip is named from (`modelChipLabel`, the Mac's pill). */
  chosenModel?: string;
  runningModel?: string;
  effort?: EffortLevel | null;
  /** `LiveSessionState.effort.applied`: the level the CLI reports, which the chip names as the sheet's checked row does. */
  applied?: EffortLevel | null;
  ultracode?: boolean;
  /** `LiveSessionState.ultracode.applied`: the ultracode the CLI reports, which beats the stored request when it is known. */
  appliedUltracode?: boolean;
  permissionMode: PermissionMode;
  /** A mode change queued for the next idle boundary has not taken effect yet. */
  permissionModePending?: boolean;
  /** The agent the session runs on: a Grok session's chips read its own model and levels, and never Ultracode or Plan (§2e). */
  provider?: AgentProvider;
  onOpenModel(): void;
  onOpenEffort(): void;
  onOpenMode(): void;
  /**
   * The row's side padding: the card gutter on a phone, and on a wide pane whatever lines the first chip up with the transcript's
   * readable column (src/layout `readableGutter`).
   */
  gutter?: number;
}

export function SessionControlsRow({
  controls, models, model, chosenModel, runningModel, effort, applied, ultracode, appliedUltracode, permissionMode: storedMode, permissionModePending,
  onOpenModel, onOpenEffort, onOpenMode, provider, gutter,
}: SessionControlsProps) {
  const permissionMode = provider ? effectiveModeFor(provider, storedMode) : storedMode;
  const theme = useTheme();
  const modelName = modelChipLabel({
    ...(models ? { models } : {}), ...(chosenModel ? { chosen: chosenModel } : {}), ...(runningModel ? { running: runningModel } : {}),
  });
  // The thinking chip reads whatever the sheet behind it would show as chosen — "Ultracode" when the CLI runs it *and* this session's
  // model can, else the effective level — so a stored preference the model cannot honour never shows up as the value.
  const thinking = effortChipLabel({ models, model, effort, applied, ultracode, appliedUltracode, ...(provider ? { provider } : {}) });

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.row, { paddingHorizontal: gutter ?? theme.layout.cardGutter }]}
    >
      <Chip label={modelName} control={controls.model} onPress={onOpenModel} icon={<Cpu size={13} color={theme.colours.text3} />} />
      <Chip label={thinking} control={controls.effort} onPress={onOpenEffort} icon={<Brain size={13} color={theme.colours.text3} />} />
      <Chip
        label={permissionModePending ? `${MODE_META[permissionMode].short} (pending)` : MODE_META[permissionMode].short}
        control={controls.permissionMode}
        onPress={onOpenMode}
        icon={<Shield size={13} color={MODE_META[permissionMode].risk === 'high' ? theme.colours.warning : theme.colours.text3} />}
      />
    </ScrollView>
  );
}

function Chip({ label, control, onPress, icon }: { label: string; control: ControlState; onPress(): void; icon: ReactNode }) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      // Tappable either way: the sheet it opens is where the reason is explained and where the owner can retry a cold sync.
      {...(control.enabled ? {} : { accessibilityHint: control.reason })}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        {
          backgroundColor: pressed ? theme.colours.surfaceHover : theme.colours.surface,
          borderColor: theme.colours.borderSoft,
          borderRadius: theme.radii.pill,
        },
      ]}
    >
      {icon}
      <Text variant="meta" tone={control.enabled ? 'text2' : 'text3'} numberOfLines={1}>
        {label}
      </Text>
      {control.enabled ? null : (
        <View style={styles.lock}>
          <Lock size={10} color={theme.colours.text4} />
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 28, paddingHorizontal: 11, borderWidth: StyleSheet.hairlineWidth },
  lock: { marginLeft: -1 },
});
