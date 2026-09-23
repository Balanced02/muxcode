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

import { effortChoiceLabel } from '@shared/effort';
import { MODE_META } from '@shared/permissionModes';
import type { AccountModel, EffortLevel, PermissionMode } from '@shared/models';

import { useTheme } from '../../theme';
import { Text } from '../Text';
import { currentEffortChoice, type ControlState, type SessionControls as Controls } from '../../session/controls';

export interface SessionControlsProps {
  controls: Controls;
  models?: readonly AccountModel[];
  model?: string;
  effort?: EffortLevel | null;
  ultracode?: boolean;
  permissionMode: PermissionMode;
  /** A mode change queued for the next idle boundary has not taken effect yet. */
  permissionModePending?: boolean;
  onOpenModel(): void;
  onOpenEffort(): void;
  onOpenMode(): void;
}

export function SessionControlsRow({
  controls, models, model, effort, ultracode, permissionMode, permissionModePending, onOpenModel, onOpenEffort, onOpenMode,
}: SessionControlsProps) {
  const theme = useTheme();
  const modelName = models?.find((m) => m.value === model)?.displayName ?? model ?? 'Default model';
  // The thinking chip reads whatever the sheet behind it would show as chosen — "Ultracode" when it is on *and* this session's
  // model can run it, else the effective level — so a stored preference the model cannot honour never shows up as the value.
  // "Default thinking" rather than the sheet's bare "Default": a chip is read on its own, without the sheet's title beside it.
  const choice = currentEffortChoice({ models, model, effort, ultracode });
  const thinking = choice === null ? 'Default thinking' : effortChoiceLabel(choice);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.row, { paddingHorizontal: theme.layout.cardGutter }]}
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
