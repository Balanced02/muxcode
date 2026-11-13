// A route that does not exist — which on a phone means a deep link that has gone stale, most likely a `muxcode://` invite
// pointing at a screen an older build had.

import { Link } from 'expo-router';
import { StyleSheet, View } from 'react-native';

import { Screen, Text } from '../src/components';
import { Column, NARROW_COLUMN_WIDTH } from '../src/layout';
import { useTheme } from '../src/theme';

export default function NotFound() {
  const theme = useTheme();
  return (
    <Screen>
      <Column max={NARROW_COLUMN_WIDTH}>
        <View style={[styles.centre, { padding: theme.space['3xl'], gap: theme.space.lg }]}>
          <Text variant="pageTitle">That link went nowhere</Text>
          <Text variant="secondary">The screen it points at is not in this version of the app.</Text>
          <Link href="/" style={{ color: theme.colours.primaryText }}>
            <Text tone="primaryText">Back to Sessions</Text>
          </Link>
        </View>
      </Column>
    </Screen>
  );
}

const styles = StyleSheet.create({
  centre: { flex: 1, alignItems: 'flex-start', justifyContent: 'center' },
});
