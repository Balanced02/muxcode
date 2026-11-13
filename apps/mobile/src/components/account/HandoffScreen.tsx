// "Continue with <alias>": the screen this whole app exists for (canvas s09, DESIGN §6.3, docs/REMOTE.md §8 phase 5).
//
// An account hits its limit at nine in the evening. This is where the owner reads what is about to move, what is about to stay,
// and — when the two accounts are in different organisations — what is about to be sent across that boundary, before anything
// is sent at all.
//
// It is a screen rather than a sheet because it is the one decision in the app with a consequence the phone cannot undo: it
// gets the full height, the two accounts drawn side by side, and its call to action pinned to the bottom. It is presented as a
// full-screen modal rather than an expo-router route because it is opened from the switcher sheet and dismissed back into it;
// the back chevron is the way out, and Android's back gesture goes the same way.
//
// Every judgement shown here is the Mac's. `handoffPreview` computes the warnings, the crossing and the recommended mode;
// `src/session/switching.ts` turns them into these lines; this file only draws them.

import ArrowRight from 'lucide-react-native/icons/arrow-right';
import Check from 'lucide-react-native/icons/check';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Account, HandoffMode, HandoffPreview, SwitchPreview } from '@shared/models';

import { Column } from '../../layout/Column';

import { alpha } from '../../theme/colour';
import { useTheme } from '../../theme/ThemeProvider';
import type { ControlState } from '../../session/controls';
import {
  handoffIntro, handoffTitle, isHandoffPreview, summaryMeta, summaryPreview, type SwitchView,
} from '../../session/switching';
import { AccountBadge } from '../AccountBadge';
import { Button } from '../Button';
import { ALL_ORIENTATIONS } from '../sheets/Sheet';
import { Text } from '../Text';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';

export interface HandoffScreenProps {
  open: boolean;
  /** Back to the switcher sheet. */
  onBack(): void;
  /** The account the session runs on now. Absent while the catalogue is still cold. */
  from?: Account;
  /** The target, as the catalogue knows it. Absent means it has gone — and `view.blocker` will say so. */
  target?: Account;
  /** What to call the target in the title when its record is not here. */
  targetAlias?: string;
  /** `loading` while the preview is in flight, `failed` when it did not build, `continuing` while `continueOn` runs. */
  state: 'loading' | 'failed' | 'ready' | 'continuing';
  /** The Mac's own words for a preview that failed. */
  failure?: string;
  onRetry(): void;
  preview?: SwitchPreview | HandoffPreview;
  view?: SwitchView;
  mode: HandoffMode;
  onModeChange(mode: HandoffMode): void;
  acknowledged: boolean;
  onAcknowledge(next: boolean): void;
  /** The `switchAccount` channel: whether this phone may do it at all, and why not. */
  control: ControlState;
  onContinue(): void;
}

export function HandoffScreen({
  open, onBack, from, target, targetAlias, state, failure, onRetry, preview, view, mode, onModeChange, acknowledged,
  onAcknowledge, control, onContinue,
}: HandoffScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const alias = target?.alias ?? targetAlias;
  const pkg = mode === 'summary' && isHandoffPreview(preview) ? preview.package : undefined;

  return (
    // Every orientation (an iPad held sideways; Info.plist keeps a phone portrait), and on a tablet the page keeps a column's width,
    // centred (src/layout `Column`, DESIGN §6.17 "On a tablet").
    <Modal visible={open} animationType="slide" supportedOrientations={[...ALL_ORIENTATIONS]} onRequestClose={onBack}>
      <View style={[styles.fill, { backgroundColor: theme.colours.bg, paddingTop: insets.top }]}>
        <Column>
          <View style={styles.header}>
            <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} hitSlop={12} style={styles.back}>
              <ChevronLeft size={22} color={theme.colours.text2} strokeWidth={1.8} />
            </Pressable>
            <Text variant="screenTitle" numberOfLines={1} style={styles.headerTitle}>
              {handoffTitle(alias)}
            </Text>
          </View>

          <ScrollView
            style={styles.body}
            contentContainerStyle={[styles.bodyContent, { paddingHorizontal: theme.layout.gutter }]}
            keyboardShouldPersistTaps="handled"
          >
            {/* The two accounts, in the order the move happens. Drawn even while the preview loads, because the one thing the
                owner already knows is which two accounts this is about. */}
            <View style={styles.accounts}>
              <AccountTile account={from} fallbackAlias="this account" />
              <ArrowRight size={22} color={theme.colours.text4} strokeWidth={1.8} />
              <AccountTile account={target} fallbackAlias={alias ?? 'the other account'} />
            </View>

            <Text variant="paragraph" style={styles.intro}>
              {handoffIntro(alias)}
            </Text>

            {!control.enabled && control.reason ? <CapabilityNote reason={control.reason} /> : null}

            {state === 'loading' ? (
              <Text variant="secondary">Working out what changes…</Text>
            ) : state === 'failed' ? (
              <View style={styles.block}>
                <Text variant="secondary" tone="errorText">
                  {failure ?? 'Your Mac did not answer.'}
                </Text>
                <Button label="Try again" variant="secondary" onPress={onRetry} style={styles.retry} />
              </View>
            ) : preview && view ? (
              <>
                <View style={styles.options}>
                  {/* A way the target can't take (Full history to or from Grok) stays listed with why, and does nothing when pressed. */}
                  {view.modes.map((o) => (
                    <OptionRow
                      key={o.value}
                      title={o.title}
                      description={o.description}
                      selected={mode === o.value}
                      {...(o.recommended ? { badge: 'Recommended' } : {})}
                      {...(o.unavailable ? { unavailable: o.unavailable } : {})}
                      onPress={() => onModeChange(o.value)}
                    />
                  ))}
                </View>

                {/* What the other account will actually be given. It is shown because "continue with a summary" is usually the
                    recommendation, and agreeing to send a paragraph you have not read is not agreeing. */}
                {pkg ? (
                  <View style={[styles.summary, { backgroundColor: theme.colours.surface2, borderRadius: theme.radii.control }]}>
                    <Text variant="mono" tone="transcript" style={styles.summaryText}>
                      {summaryPreview(pkg)}
                    </Text>
                    <Text variant="meta" tone="text4" style={styles.counter}>
                      {summaryMeta(pkg)}
                    </Text>
                  </View>
                ) : null}

                {preview.configDiffs.length > 0 ? (
                  <View style={styles.block}>
                    <Text variant="section">What changes</Text>
                    {preview.configDiffs.map((line) => (
                      <Text key={line} variant="secondary">
                        {`· ${line}`}
                      </Text>
                    ))}
                  </View>
                ) : null}

                {view.warnings.length > 0 ? (
                  <View style={styles.block}>
                    <Text variant="section">Worth knowing</Text>
                    {view.warnings.map((line) => (
                      <Text key={line} variant="secondary" tone="warningText">
                        {`· ${line}`}
                      </Text>
                    ))}
                  </View>
                ) : null}

                {/* The organisation notice. `continueOn` refuses without it, and it names the organisation rather than merely
                    admitting one exists (ARCHITECTURE §0 rule 7). A change of provider always asks, and names the other company. */}
                {view.needsAck ? (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: acknowledged }}
                    accessibilityLabel={view.ackLabel}
                    accessibilityHint={view.ackDetail}
                    onPress={() => onAcknowledge(!acknowledged)}
                    style={[
                      styles.ack,
                      {
                        backgroundColor: alpha(theme.colours.warning, 6),
                        borderColor: alpha(theme.colours.warning, 40),
                        borderRadius: theme.radii.card,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.box,
                        {
                          borderColor: acknowledged ? theme.colours.primary : theme.colours.borderStrong,
                          backgroundColor: acknowledged ? theme.colours.primary : 'transparent',
                          borderRadius: theme.radii.chip - 2,
                        },
                      ]}
                    >
                      {acknowledged ? <Check size={11} color={theme.colours.onPrimary} /> : null}
                    </View>
                    <View style={styles.ackBody}>
                      <Text variant="ui" tone="warningText">
                        {view.ackLabel}
                      </Text>
                      <Text variant="meta">{view.ackDetail}</Text>
                    </View>
                  </Pressable>
                ) : null}
              </>
            ) : null}
          </ScrollView>

          <View style={[styles.footer, { paddingHorizontal: theme.layout.gutter, paddingBottom: insets.bottom + theme.space['4xl'] }]}>
            {view?.blocker ? (
              <Text variant="meta" tone="warningText">
                {view.blocker}
              </Text>
            ) : null}
            <Button
              label="Continue"
              variant="primary"
              busy={state === 'continuing'}
              disabled={state !== 'ready' || view?.blocker != null || !control.enabled}
              {...(view?.blocker
                ? { disabledReason: view.blocker }
                : control.reason
                  ? { disabledReason: control.reason }
                  : {})}
              onPress={onContinue}
            />
          </View>
        </Column>
      </View>
    </Modal>
  );
}

/** One of the two tiles: the 36 pt monogram with its alias under it. */
function AccountTile({ account, fallbackAlias }: { account?: Account; fallbackAlias: string }) {
  return (
    <View style={styles.tile}>
      <AccountBadge {...(account ? { account } : {})} size="xl" />
      <Text variant="meta" tone="text2" numberOfLines={1}>
        {account?.alias ?? fallbackAlias}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingTop: 6, paddingBottom: 16 },
  back: { padding: 2 },
  headerTitle: { flex: 1, minWidth: 0 },
  body: { flex: 1 },
  bodyContent: { paddingTop: 6, paddingBottom: 24, gap: 20 },
  accounts: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, paddingVertical: 20 },
  tile: { alignItems: 'center', gap: 6 },
  intro: { textAlign: 'center' },
  options: { gap: 10 },
  summary: { padding: 12, paddingHorizontal: 14, gap: 8 },
  // 1.7, wider than `mono`'s own leading: four labelled blocks read as a document here, not as a code line.
  summaryText: { lineHeight: 19.55 },
  counter: { textAlign: 'right' },
  block: { gap: 4 },
  retry: { alignSelf: 'flex-start' },
  ack: { flexDirection: 'row', gap: 10, padding: 12, borderWidth: StyleSheet.hairlineWidth },
  box: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, marginTop: 1 },
  ackBody: { flex: 1, minWidth: 0, gap: 3 },
  footer: { gap: 8, paddingTop: 14 },
});
