// A heading in the sessions list (DESIGN §0 R1 project group).
//
// Two of them, and the difference is the point of the screen. A project heading is a quiet 10.5 px word in the gutter. The
// "Awaiting you" heading is the lid of the amber block at the top: the same word, in the warning colour, on the 6 % wash and
// the 2 px rail that its rows continue underneath. The rail is drawn a row at a time rather than as one wrapper, so the block
// stays a run of recyclable cells however many sessions are waiting (src/session/groups.ts).

import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { AWAITING, type SessionGroup } from '../../session/groups';
import { alpha } from '../../theme/colour';
import { useTheme } from '../../theme/ThemeProvider';
import { Text } from '../Text';

export interface GroupHeaderProps {
  group: SessionGroup;
  /** A heading with the space above it already there — under the title, or under the awaiting block's own margin. */
  first?: boolean;
}

export const GroupHeader = memo(function GroupHeader({ group, first = false }: GroupHeaderProps) {
  const theme = useTheme();

  if (group.key === AWAITING) {
    return (
      <View
        style={[
          styles.awaiting,
          {
            marginHorizontal: theme.layout.listGutter,
            backgroundColor: alpha(theme.colours.warning, 6),
            borderLeftColor: theme.colours.warning,
            borderTopRightRadius: theme.radii.control,
          },
        ]}
      >
        <Text variant="section" tone="warning">
          {group.name}
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.header, { paddingHorizontal: theme.layout.listGutter, paddingTop: first ? 0 : theme.space['2xl'] }]}>
      <Text variant="section">{group.name}</Text>
    </View>
  );
});

const styles = StyleSheet.create({
  header: { paddingBottom: 6 },
  // 12 above the label is the block's own 2 pt lid plus the label's 10; the 12 to its left clears the rail the rows share.
  awaiting: { borderLeftWidth: 2, paddingTop: 12, paddingBottom: 2, paddingHorizontal: 12 },
});
