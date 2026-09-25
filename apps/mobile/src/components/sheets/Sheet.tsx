// A bottom sheet: how a phone asks a question that would be a popover on the Mac (DESIGN §6.2 pickers, §7 motion).
//
// Every picker in phase 5 is one of these — model, effort, permission mode, the account switch, a new session, the prompt
// history. They are sheets rather than full screens because the transcript behind them is the context for the choice, and
// because a sheet is dismissed with the thumb that opened it.
//
// Three things worth stating:
//   - **`presentationStyle="overFullScreen"` with a transparent modal**, so the transcript stays visible behind the scrim.
//   - **The chrome is the canvas's**, not glass: a grabber, then the title on the same solid surface as the rows under it
//     (#1A1C20, radius 16 on the two top corners, a single hairline along the top edge). The canvas draws no close button, so
//     the scrim is the dismiss target — and it is a labelled button, so VoiceOver has one too.
//   - **The bottom inset is the sheet's own.** `Screen` deliberately excludes the bottom edge because the tab bar handles it;
//     a sheet has no tab bar under it, so it insets itself or its last row sits on the home indicator.

import X from 'lucide-react-native/icons/x';
import type { ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../../theme/ThemeProvider';
import { Text } from '../Text';

export interface SheetProps {
  open: boolean;
  onClose(): void;
  title: string;
  /** One line under the title: what this choice affects, or where it applies. */
  subtitle?: string;
  children: ReactNode;
  /** Pinned under the body, outside the scroll: Continue, Archive, Send. */
  footer?: ReactNode;
  /**
   * An × beside the title. A sheet that is a place of its own (the Inbox's queue) rather than a passing choice gets one, because
   * the scrim above a tall sheet is a thin strip to aim at.
   */
  closeButton?: boolean;
}

export function Sheet({ open, onClose, title, subtitle, children, footer, closeButton }: SheetProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <Modal visible={open} transparent animationType="slide" presentationStyle="overFullScreen" onRequestClose={onClose}>
      <View style={styles.fill}>
        {/* The scrim is the dismiss target, and it is a button so VoiceOver can reach it: a sheet that can only be closed by
            a swipe is a sheet a screen-reader user is trapped in. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Close ${title}`}
          onPress={onClose}
          style={[styles.scrim, { backgroundColor: theme.colours.scrim }]}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.colours.surface2,
              borderTopColor: theme.colours.border,
              borderTopLeftRadius: theme.radii.sheet,
              borderTopRightRadius: theme.radii.sheet,
              paddingBottom: insets.bottom + theme.space['3xl'],
            },
          ]}
        >
          {/* Decorative: RN's Modal has no drag-to-dismiss, so the grabber says "this came up from the bottom" and nothing
              more. It is hidden from the accessibility tree rather than announced as an empty view. */}
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.grabber, { backgroundColor: theme.colours.text4 }]}
          />

          <View style={[styles.headingRow, { paddingHorizontal: theme.layout.gutter }]}>
            <View style={styles.heading}>
              <Text variant="sheetTitle" numberOfLines={2}>
                {title}
              </Text>
              {subtitle ? <Text variant="secondary">{subtitle}</Text> : null}
            </View>
            {closeButton ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Close ${title}`} onPress={onClose} style={styles.close}>
                <X size={20} strokeWidth={2} color={theme.colours.text3} />
              </Pressable>
            ) : null}
          </View>

          <ScrollView
            style={styles.body}
            contentContainerStyle={[styles.bodyContent, { paddingHorizontal: theme.layout.gutter }]}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>

          {footer ? (
            <View style={[styles.footer, { paddingHorizontal: theme.layout.gutter, borderTopColor: theme.colours.borderSoft }]}>
              {footer}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  // 88 % rather than a fixed height: the tallest sheet here is a file search over a long list, and the shortest is three rows.
  sheet: { maxHeight: '88%', paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  grabber: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginTop: 2, marginBottom: 12 },
  headingRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  heading: { flex: 1, gap: 4, paddingBottom: 6 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -10, marginRight: -12 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { paddingTop: 6, paddingBottom: 8, gap: 10 },
  footer: { flexDirection: 'row', gap: 10, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
