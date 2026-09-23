// One archived session, and the one thing this phone can do with it (DESIGN §6.18, §6.17's phone ramp).
//
// The Mac's row carries Restore, Reveal folder and a destructive Delete. This one carries Restore alone, because the other two
// are `never` or behind a capability plus a guard for a paired device — so the screen says that under the list rather than
// quietly drawing a shorter row (docs/REMOTE.md §9).
//
// No `AccountBadge`: `ArchivedSession` carries an alias and not an `Account`, so the alias rides the mono line exactly as it
// does on the Mac, rather than the row inventing a monogram from a string.

import ArchiveRestore from 'lucide-react-native/icons/archive-restore';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import type { ArchivedSession } from '@shared/models';

import { archivedMetaLine } from '../../session/archived';
import type { ControlState } from '../../session/controls';
import { useTheme } from '../../theme/ThemeProvider';
import { Button } from '../Button';
import { Text } from '../Text';

export interface ArchivedRowProps {
  row: ArchivedSession;
  now: number;
  /** This row's Restore is in flight. Only ever one at a time, so the screen holds the id rather than the row holding a flag. */
  busy: boolean;
  /** `controls.unarchive`. Off means the button stays and explains itself; the screen shows the same sentence. */
  control: ControlState;
  onRestore(row: ArchivedSession): void;
}

export const ArchivedRow = memo(function ArchivedRow({ row, now, busy, control, onRestore }: ArchivedRowProps) {
  const theme = useTheme();
  const { conversation } = row;

  return (
    <View
      style={[
        styles.row,
        {
          paddingHorizontal: theme.layout.listGutter,
          borderBottomColor: theme.colours.borderSoft,
        },
      ]}
    >
      <View style={styles.body}>
        <Text variant="sessionTitle" numberOfLines={1}>
          {conversation.title}
        </Text>
        <Text variant="mono" numberOfLines={1} style={styles.meta}>
          {archivedMetaLine(row, now)}
        </Text>
      </View>
      <Button
        label="Restore"
        variant="secondary"
        busy={busy}
        disabled={!control.enabled}
        {...(control.enabled ? {} : { disabledReason: control.reason ?? 'Not available from this phone.' })}
        icon={<ArchiveRestore size={15} color={theme.colours.text} />}
        onPress={() => onRestore(row)}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  body: { flex: 1, minWidth: 0 },
  meta: { marginTop: 3 },
});
