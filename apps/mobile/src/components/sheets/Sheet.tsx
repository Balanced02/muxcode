// A bottom sheet: how a phone asks a question that would be a popover on the Mac (DESIGN §6.2 pickers, §7 motion).
//
// Every picker in phase 5 is one of these — model, effort, permission mode, the account switch, a new session, the prompt
// history. They are sheets rather than full screens because the transcript behind them is the context for the choice, and
// because a sheet is dismissed with the thumb that opened it.
//
// Three things worth stating:
//   - **`presentationStyle="overFullScreen"` with a transparent modal**, so the transcript stays visible behind the scrim.
//   - **The header is glass, the body is not.** Glass belongs to floating chrome; a list of options is content, and content
//     stays on a solid surface where the type tokens' contrast was drawn (src/components/Glass.tsx).
//   - **The bottom inset is the sheet's own.** `Screen` deliberately excludes the bottom edge because the tab bar handles it;
//     a sheet has no tab bar under it, so it insets itself or its last row sits on the home indicator.

import X from 'lucide-react-native/icons/x';
import type { ReactNode } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../../theme/ThemeProvider';
import { Glass } from '../Glass';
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
}

export function Sheet({ open, onClose, title, subtitle, children, footer }: SheetProps) {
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
              backgroundColor: theme.colours.elevated,
              borderColor: theme.colours.border,
              borderTopLeftRadius: theme.radii.modal,
              borderTopRightRadius: theme.radii.modal,
              paddingBottom: insets.bottom + theme.space.lg,
            },
          ]}
        >
          <Glass intensity="thick" style={[styles.header, { borderBottomColor: theme.colours.border }]}>
            <View style={styles.headerBody}>
              <Text variant="sessionTitle" numberOfLines={1}>
                {title}
              </Text>
              {subtitle ? (
                <Text variant="meta" numberOfLines={2}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={12} style={styles.close}>
              <X size={18} color={theme.colours.text3} />
            </Pressable>
          </Glass>

          <ScrollView style={styles.body} contentContainerStyle={styles.bodyContent} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>

          {footer ? <View style={[styles.footer, { borderTopColor: theme.colours.border }]}>{footer}</View> : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  scrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  // 88 % rather than a fixed height: the tallest sheet here is a file search over a long list, and the shortest is three rows.
  sheet: { maxHeight: '88%', borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  headerBody: { flex: 1, minWidth: 0, gap: 2 },
  close: { padding: 2 },
  body: { flexGrow: 0, flexShrink: 1 },
  bodyContent: { paddingHorizontal: 20, paddingVertical: 14, gap: 10 },
  footer: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
});
