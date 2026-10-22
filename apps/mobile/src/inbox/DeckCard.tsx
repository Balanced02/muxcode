// One decision, full screen (docs/REMOTE.md §7; the d2 sample's deck card): the desktop detail pane's frame at phone size. A kicker
// ("Needs you · Permission", how long it has waited), the session and where it runs, the last thing Claude said, the action itself
// (the approvals card, or a limit, error or review card), the session's latest calls, and a footer with the way into the session or
// its agents and the next card.
//
// The card scrolls inside itself and the footer stays put: a question with long options must not push "Next" off the phone.
// Everything it shows is handed in; it computes nothing (src/inbox/deck.ts words every line).

import ArrowUpRight from 'lucide-react-native/icons/arrow-up-right';
import Check from 'lucide-react-native/icons/check';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import CircleX from 'lucide-react-native/icons/circle-x';
import Clock from 'lucide-react-native/icons/clock';
import Timer from 'lucide-react-native/icons/timer';
import Workflow from 'lucide-react-native/icons/workflow';
import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { timeAgo } from '@shared/format';

import { AccountBadge } from '../components/AccountBadge';
import { ProviderMark } from '../components/ProviderMark';
import { Text } from '../components/Text';
import { useTheme } from '../theme/ThemeProvider';
import type { CardContext, CardMeta, FooterAction, RecentCall } from './deck';

const KICKER_TONE = { warning: { dot: 'warning', text: 'warningText' }, error: { dot: 'error', text: 'errorText' }, purple: { dot: 'purple', text: 'purpleText' } } as const;

export interface DeckCardProps {
  title: string;
  kicker: { text: string; tone: 'warning' | 'error' | 'purple' };
  waited?: string;
  /** `waited` counts down to an estimated stop ("≈ 5 min left", a time limit still ahead): a timer in `warning-text`, not the clock. */
  countdown?: boolean;
  meta: CardMeta;
  /** What the card's session said and did; undefined until its one `conversations.open` answers. */
  context?: CardContext;
  /** The summary's one-line activity: all the card has to go on until the context lands (REMOTE.md §7, a round trip per item). */
  activityLine?: string;
  /** False for a plan, whose own card already shows what the agent wrote. */
  showSaid: boolean;
  children: ReactNode;
  footer: FooterAction;
  nextTitle?: string;
  onFooter(): void;
  onNext?(): void;
  now: number;
}

export function DeckCard({ title, kicker, waited, countdown, meta, context, activityLine, showSaid, children, footer, nextTitle, onFooter, onNext, now }: DeckCardProps) {
  const theme = useTheme();
  const tone = KICKER_TONE[kicker.tone];
  const said = context?.said.trim();
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: theme.colours.surface,
          borderColor: theme.isDark ? theme.colours.borderSoft : theme.colours.border,
          ...(theme.isDark ? {} : styles.lightShadow),
        },
      ]}
    >
      <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
        <View style={styles.kicker}>
          <View style={[styles.kickerDot, { backgroundColor: theme.colours[tone.dot] }]} />
          <Text variant="section" tone={tone.text} style={styles.grow} numberOfLines={1}>
            {kicker.text}
          </Text>
          {waited ? (
            <View style={styles.waited}>
              {countdown ? (
                <Timer size={11} strokeWidth={2} color={theme.colours.warningText} />
              ) : (
                <Clock size={11} strokeWidth={2} color={theme.colours.text3} />
              )}
              <Text variant="meta" {...(countdown ? { tone: 'warningText' as const } : {})}>{waited}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.heading}>
          <Text variant="screenTitle" numberOfLines={2}>{title}</Text>
          <MetaLine meta={meta} />
        </View>

        {showSaid ? (
          said ? (
            <View style={styles.said}>
              <ProviderMark provider={meta.provider ?? 'claude'} size={20} />
              <Text variant="transcript" style={styles.saidText} numberOfLines={6}>{said}</Text>
            </View>
          ) : !context && activityLine ? (
            // The round trip has not come back yet: the summary's line is what the Mac already said about this session.
            <View style={styles.said}>
              <ProviderMark provider={meta.provider ?? 'claude'} size={20} />
              <Text variant="secondary" tone="text3" style={styles.saidText} numberOfLines={2}>{activityLine}</Text>
            </View>
          ) : null
        ) : null}

        {children}

        {/* The digest sits on the footer, as the sample draws it: any room left over goes above it, not under it. */}
        <View style={styles.spacer} />
        {context && context.recent.length > 0 ? <Digest recent={context.recent} count={context.count} now={now} /> : null}
      </ScrollView>

      <View style={[styles.footer, { borderTopColor: theme.colours.borderSoft }]}>
        <Pressable accessibilityRole="button" onPress={onFooter} style={styles.footerLeft} hitSlop={4}>
          {footer.kind === 'agents' ? (
            <Workflow size={14} strokeWidth={2} color={theme.colours.text2} />
          ) : (
            <ArrowUpRight size={14} strokeWidth={2} color={theme.colours.text2} />
          )}
          <Text variant="buttonSmall" tone="text2" numberOfLines={1}>{footer.label}</Text>
        </Pressable>
        <View style={styles.grow} />
        {nextTitle && onNext ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Next: ${nextTitle}, without deciding this one`}
            onPress={onNext}
            style={styles.footerRight}
            hitSlop={4}
          >
            <Text variant="buttonSmall" tone="primaryText" numberOfLines={1} style={styles.shrink}>{`Next: ${nextTitle}`}</Text>
            <ChevronRight size={14} strokeWidth={2.2} color={theme.colours.primaryText} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/** Harbor · feature/carer-home · [CW] claude-work · Ask — the items wrap, and no line starts or ends on a dot. */
function MetaLine({ meta }: { meta: CardMeta }) {
  const theme = useTheme();
  const parts: ReactNode[] = [];
  if (meta.project) parts.push(<Text key="p" variant="secondary">{meta.project}</Text>);
  if (meta.branch) parts.push(<Text key="b" variant="mono" style={styles.mono11} numberOfLines={1}>{meta.branch}</Text>);
  if (meta.account) {
    parts.push(
      <View key="a" style={styles.account}>
        <AccountBadge {...(meta.account.account ? { account: meta.account.account } : { fallback: meta.account.monogram })} size="sm" />
        <Text variant="mono" style={styles.mono11}>{meta.account.alias}</Text>
      </View>,
    );
  }
  if (meta.mode) parts.push(<Text key="m" variant="secondary">{meta.mode}</Text>);
  return (
    <View style={styles.metaClip}>
      <View style={styles.metaRow}>
        {parts.map((p, i) => (
          <View key={i} style={styles.metaItem}>
            <View style={[styles.metaDot, { backgroundColor: theme.colours.text4 }]} />
            {p}
          </View>
        ))}
      </View>
    </View>
  );
}

/** "In this session": the newest calls, the one being asked about left out (it is the card). */
function Digest({ recent, count, now }: { recent: RecentCall[]; count?: string; now: number }) {
  const theme = useTheme();
  return (
    <View style={styles.digest}>
      <View style={styles.digestHead}>
        <Text variant="section" style={styles.grow}>In this session</Text>
        {count ? <Text variant="meta">{count}</Text> : null}
      </View>
      {recent.map((call) => (
        <View key={call.id} style={styles.digestRow} accessible accessibilityLabel={`${call.verb} ${call.target}, ${timeAgo(call.at, now, 'long')}`}>
          {call.status === 'error' ? (
            <CircleX size={12} strokeWidth={2.4} color={theme.colours.errorText} />
          ) : call.status === 'running' ? (
            <View style={[styles.running, { backgroundColor: theme.colours.primary }]} />
          ) : (
            <Check size={12} strokeWidth={3} color={theme.colours.success} />
          )}
          <Text variant="ui" style={styles.digestVerb} numberOfLines={1}>{call.verb}</Text>
          <Text variant="mono" style={[styles.mono11, styles.grow]} numberOfLines={1} ellipsizeMode="middle">{call.target}</Text>
          {call.stats && (call.stats.add > 0 || call.stats.del > 0) ? (
            // A new file is "+42", not "+42 −0": only the side that changed is said, as the desktop's tool row says it.
            <Text variant="mono" style={styles.stats}>
              {call.stats.add > 0 ? <Text variant="mono" tone="successText" style={styles.stats}>{`+${call.stats.add}`}</Text> : null}
              {call.stats.add > 0 && call.stats.del > 0 ? ' ' : null}
              {call.stats.del > 0 ? <Text variant="mono" tone="errorText" style={styles.stats}>{`−${call.stats.del}`}</Text> : null}
            </Text>
          ) : null}
          <Text variant="meta" style={styles.age}>{call.at > 0 ? timeAgo(call.at, now, 'short') : ''}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flex: 1, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  lightShadow: { shadowColor: '#141412', shadowOpacity: 0.06, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 1 },
  scroll: { flex: 1 },
  body: { flexGrow: 1, paddingTop: 14, paddingHorizontal: 16, paddingBottom: 12, gap: 10 },
  spacer: { flexGrow: 1, marginTop: -10 },
  grow: { flex: 1, minWidth: 0 },
  shrink: { flexShrink: 1 },
  kicker: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 16 },
  kickerDot: { width: 6, height: 6, borderRadius: 3 },
  waited: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  heading: { gap: 5 },
  metaClip: { overflow: 'hidden' },
  // Every item carries its dot, and the row starts 9 pt to the left, so the dot of whichever item begins a line is clipped away.
  metaRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', marginLeft: -9, columnGap: 6, rowGap: 4 },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
  metaDot: { width: 3, height: 3, borderRadius: 1.5 },
  account: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  mono11: { fontSize: 11 },
  said: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  saidText: { flex: 1, marginTop: -1 },
  digest: { marginTop: 4 },
  digestHead: { flexDirection: 'row', alignItems: 'center', height: 20, marginBottom: 2 },
  digestRow: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 26 },
  digestVerb: { fontSize: 12, width: 38 },
  running: { width: 6, height: 6, borderRadius: 3, marginHorizontal: 3 },
  stats: { fontSize: 10.5 },
  age: { minWidth: 24, textAlign: 'right' },
  footer: { flexDirection: 'row', alignItems: 'center', height: 48, paddingHorizontal: 16, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  footerLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 44 },
  footerRight: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 44, flexShrink: 1, maxWidth: '62%' },
});
