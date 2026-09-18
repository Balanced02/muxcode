// A project heading in the sessions list (DESIGN §0 R1 project group).

import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import type { SessionGroup } from '../../session/groups';
import { Text } from '../Text';

export const GroupHeader = memo(function GroupHeader({ group }: { group: SessionGroup }) {
  return (
    <View style={styles.header}>
      <Text variant="section">{group.name}</Text>
      <Text variant="meta" tone="text4">
        {group.sessions.length}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4, paddingTop: 16, paddingBottom: 6 },
});
