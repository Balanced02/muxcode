// A page's column: the full width on a phone, a centred measure on a tablet (DESIGN §6.17 "On a tablet").
//
// A page that is a stack of cards (Settings), a list of rows (Archived sessions) or one composition (pairing) does not get better
// at 1,300 points wide — its paragraphs only get longer. So it keeps the width it was drawn at, centred, and the canvas around it
// stays `bg`. On a phone the cap is wider than the screen and this is a plain flex child.

import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { COLUMN_WIDTH } from './windowClass';

export interface ColumnProps {
  /** The widest the column gets (points). `COLUMN_WIDTH` for a page of cards or rows, `NARROW_COLUMN_WIDTH` for a composition. */
  max?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}

export function Column({ max = COLUMN_WIDTH, style, children }: ColumnProps) {
  return <View style={[styles.column, { maxWidth: max }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  column: { flex: 1, width: '100%', alignSelf: 'center' },
});
