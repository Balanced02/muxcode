// The deck cards that are not a request (docs/REMOTE.md §7; the desktop's LimitCard, ErrorCard and ReviewCard, DESIGN §6.8): a limit,
// a failed turn, a finished session with changes to commit, and — the phone's own — a background command near or at its time limit
// (the Mac's notice above the composer, DESIGN §6.1, in the deck's parts). Their words are src/inbox/deck.ts's; what each button may
// do is src/session/controls.ts's, so a control this phone may not use is drawn disabled with the Mac's own sentence under it.

import CircleStop from 'lucide-react-native/icons/circle-stop';
import GitCommitHorizontal from 'lucide-react-native/icons/git-commit-horizontal';
import Hourglass from 'lucide-react-native/icons/hourglass';
import OctagonAlert from 'lucide-react-native/icons/octagon-alert';
import Timer from 'lucide-react-native/icons/timer';
import type { LucideIcon } from 'lucide-react-native';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';

import { TextField } from '../approvals/TextField';
import { Button } from '../components/Button';
import { Text } from '../components/Text';
import type { ControlState } from '../session/controls';
import { parseMarkdown, type InlineSpan } from '../session/markdown';
import { alpha } from '../theme/colour';
import { useTheme } from '../theme/ThemeProvider';
import type { ErrorCardModel, LimitCardModel, ReviewCardModel, TimeLimitCardModel } from './deck';

function Heading({ icon: Icon, tone, title }: { icon: LucideIcon; tone: 'warning' | 'error' | 'purple' | 'neutral'; title: string }) {
  const theme = useTheme();
  const colour = theme.colours[tone === 'warning' ? 'warningText' : tone === 'error' ? 'errorText' : tone === 'purple' ? 'purpleText' : 'text2'];
  return (
    <View style={styles.heading}>
      <Icon size={15} strokeWidth={2} color={colour} />
      <Text variant="ui" style={styles.grow}>{title}</Text>
    </View>
  );
}

/** A problem from the last press, in the card, until the next press. */
function Problem({ text }: { text?: string }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <View style={[styles.problem, { backgroundColor: alpha(theme.colours.warning, 8), borderRadius: theme.radii.control }]}>
      <Text variant="secondary" tone="warningText">{text}</Text>
    </View>
  );
}

export interface LimitActionProps {
  model: LimitCardModel;
  busy: boolean;
  problem?: string;
  /** `conversations:continueOn` and `scheduleResumeAtReset` are both `allow`; this is only whether the phone is connected. */
  control: ControlState;
  onContinue(): void;
  onResume(): void;
}

export function LimitAction({ model, busy, problem, control, onContinue, onResume }: LimitActionProps) {
  return (
    <View style={styles.block}>
      <Heading icon={Hourglass} tone="warning" title={model.title} />
      <Text variant="secondary">{model.detail}</Text>
      <View style={styles.stack}>
        <Button label={model.continueLabel} variant="primary" size="regular" busy={busy} disabled={!control.enabled} {...(control.reason ? { disabledReason: control.reason } : {})} onPress={onContinue} />
        {model.resumeLabel ? (
          <Button label={model.resumeLabel} variant="secondary" busy={busy} disabled={!control.enabled} {...(control.reason ? { disabledReason: control.reason } : {})} onPress={onResume} />
        ) : null}
      </View>
      {!control.enabled && control.reason ? <Text variant="meta">{control.reason}</Text> : null}
      <Problem {...(problem ? { text: problem } : {})} />
    </View>
  );
}

export interface ErrorActionProps {
  model: ErrorCardModel;
  busy: boolean;
  control: ControlState;
  onWayOn(): void;
  onDismiss(): void;
}

export function ErrorAction({ model, busy, control, onWayOn, onDismiss }: ErrorActionProps) {
  const theme = useTheme();
  const way = model.wayOn;
  return (
    <View style={styles.block}>
      <Heading icon={OctagonAlert} tone="error" title={model.title} />
      <View
        style={[
          styles.errorBox,
          { backgroundColor: theme.colours.errorSoft, borderColor: alpha(theme.colours.error, 30), borderRadius: theme.radii.control },
        ]}
      >
        <ScrollView style={styles.errorScroll} nestedScrollEnabled>
          <Text variant="mono" tone="errorText" selectable>{model.text}</Text>
        </ScrollView>
      </View>
      {way.kind === 'reconnect' ? <Text variant="secondary" tone="warningText">{way.note}</Text> : null}
      <View style={styles.row}>
        {way.kind !== 'reconnect' ? (
          <Button
            label={way.label}
            variant="primary"
            size="regular"
            block
            busy={busy}
            disabled={way.kind === 'continue' && !control.enabled}
            onPress={onWayOn}
          />
        ) : null}
        {/* Local, like the desktop's: main keeps no "seen" flag, and a new failure in the same session comes back. */}
        <Button label="Dismiss" variant="secondary" block onPress={onDismiss} />
      </View>
    </View>
  );
}

export interface ReviewActionProps {
  model: ReviewCardModel;
  /** The folder's status is on its way (`git.status`, one call). */
  loading: boolean;
  message: string;
  onMessage(text: string): void;
  busy: boolean;
  problem?: string;
  /** `git:commit` is `cap: write` — "Files and Git", armed at the Mac for eight hours (REMOTE.md §3.2). */
  commit: ControlState;
  archive: ControlState;
  onCommit(): void;
  onArchive(): void;
}

export function ReviewAction({ model, loading, message, onMessage, busy, problem, commit, archive, onCommit, onArchive }: ReviewActionProps) {
  const theme = useTheme();
  return (
    <View style={styles.block}>
      <Heading icon={GitCommitHorizontal} tone="purple" title={model.title} />
      {model.counts ? (
        <Text variant="secondary">
          {`${model.counts.files} ${model.counts.files === 1 ? 'file' : 'files'} `}
          <Text variant="secondary" tone="successText">{`+${model.counts.add}`}</Text>
          {' '}
          <Text variant="secondary" tone="errorText">{`−${model.counts.del}`}</Text>
          {' · uncommitted'}
        </Text>
      ) : null}
      {loading ? (
        <View style={styles.loading}>
          <ActivityIndicator size="small" color={theme.colours.text3} />
          <Text variant="meta">Reading the folder's changes…</Text>
        </View>
      ) : model.clean ? (
        <Text variant="secondary">No uncommitted changes in this folder any more.</Text>
      ) : model.files ? (
        <View style={[styles.files, { backgroundColor: theme.colours.terminal, borderRadius: theme.radii.control }]} accessibilityLabel="Changed files">
          {model.files.map((f) => (
            <View key={f.path} style={styles.fileRow}>
              <Text variant="mono" style={styles.grow} numberOfLines={1} ellipsizeMode="middle">{f.path}</Text>
              {f.add > 0 ? <Text variant="mono" tone="successText">{`+${f.add}`}</Text> : null}
              {f.del > 0 ? <Text variant="mono" tone="errorText">{`−${f.del}`}</Text> : null}
            </View>
          ))}
          {model.more > 0 ? <Text variant="meta">{`and ${model.more} more`}</Text> : null}
        </View>
      ) : null}
      {!model.clean ? (
        <TextField
          value={message}
          onChangeText={onMessage}
          editable={commit.enabled && !busy}
          placeholder="Commit message"
          accessibilityLabel="Commit message"
        />
      ) : null}
      <View style={styles.row}>
        {!model.clean ? (
          <Button
            label="Commit"
            variant="primary"
            size="regular"
            block
            busy={busy}
            disabled={!commit.enabled || message.trim() === ''}
            disabledReason={commit.reason ?? 'Write a commit message first.'}
            onPress={onCommit}
          />
        ) : null}
        <Button label="Archive" variant="secondary" block busy={busy} disabled={!archive.enabled} onPress={onArchive} />
      </View>
      {/* Drawn, never hidden: the owner should see that the phone could commit, and what to turn on at the Mac for it. */}
      {!commit.enabled && commit.reason && !model.clean ? <Text variant="meta">{commit.reason}</Text> : null}
      <Problem {...(problem ? { text: problem } : {})} />
    </View>
  );
}

export interface TimeLimitActionProps {
  model: TimeLimitCardModel;
  /** The ask is in flight: Ask shows Button's spinner, and the put-away button dims until the Mac answers. */
  busy: boolean;
  problem?: string;
  /** Why the ask cannot go — the composer's own reason (`askBlocker`) — or undefined when it can. */
  askBlocked?: string;
  onAsk(): void;
  onDismiss(): void;
}

/**
 * The time-limit card's action (P3): the heads-up, about 5 minutes before the estimated stop — the estimate, its bar, why it is one, and
 * the one act a phone has, Let it stop — then the stop in the same slot: the exact message "Ask Claude to start it again" sends, as the
 * approvals card shows the command it would run, over Leave it stopped. The terminal is named as the Mac's; the phone never opens one.
 */
export function TimeLimitAction({ model, busy, problem, askBlocked, onAsk, onDismiss }: TimeLimitActionProps) {
  const theme = useTheme();
  if (model.state === 'soon') {
    return (
      <View style={styles.block}>
        <Heading icon={Timer} tone="warning" title={model.title} />
        {model.command || model.limitText ? (
          <View style={styles.limitLine}>
            {model.command ? <Text variant="mono" tone="text" numberOfLines={1} style={styles.shrink}>{model.command}</Text> : null}
            {model.command && model.limitText ? <View style={[styles.metaDot, { backgroundColor: theme.colours.text4 }]} /> : null}
            {model.limitText ? <Text variant="meta">{model.limitText}</Text> : null}
          </View>
        ) : null}
        {model.bar ? (
          <View style={styles.barBlock} accessible accessibilityLabel={`${model.bar.start}, ${model.bar.stop}, an estimate`}>
            <View style={[styles.bar, { backgroundColor: theme.colours.surface3 }]}>
              <View style={[styles.barFill, { width: `${Math.round(model.bar.fraction * 1000) / 10}%`, backgroundColor: theme.colours.warning }]} />
            </View>
            <View style={styles.barEnds}>
              <Text variant="mono" tone="text3" style={styles.barText}>{model.bar.start}</Text>
              <View style={styles.grow} />
              <Text variant="mono" tone="warningText" style={[styles.barText, { fontFamily: theme.fonts.mono.medium }]}>{model.bar.stop}</Text>
            </View>
          </View>
        ) : null}
        {model.why ? <Text variant="secondary">{model.why}</Text> : null}
        <Button label={model.dismissLabel} variant="secondary" disabled={busy} onPress={onDismiss} />
        <Text variant="meta">{model.macLine}</Text>
      </View>
    );
  }
  if (model.state === 'several') {
    return (
      <View style={styles.block}>
        <Heading icon={model.tone === 'neutral' ? CircleStop : Timer} tone={model.tone} title={model.title} />
        <Button label={model.dismissLabel} variant="secondary" disabled={busy} onPress={onDismiss} />
        <Text variant="meta">{model.macLine}</Text>
      </View>
    );
  }
  return (
    <View style={styles.block}>
      {/* Neutral, as the Mac's stopped notice: nothing is urgent any more, the card only offers the way back. */}
      <Heading icon={CircleStop} tone="neutral" title={model.title} />
      <View
        style={[styles.sends, { backgroundColor: theme.colours.terminal, borderColor: theme.colours.borderSoft, borderRadius: theme.radii.control }]}
        accessible
        accessibilityLabel={`Sends Claude: ${model.message ?? ''}. It waits in the queue if Claude is mid-turn.`}
      >
        <Text variant="section">Sends Claude</Text>
        <SentMessage text={model.message ?? ''} />
        <Text variant="meta" style={styles.sendsNote}>It waits in the queue if Claude is mid-turn.</Text>
      </View>
      <View style={styles.stack}>
        <Button
          label="Ask Claude to start it again"
          variant="primary"
          size="regular"
          busy={busy}
          disabled={askBlocked !== undefined}
          {...(askBlocked ? { disabledReason: askBlocked } : {})}
          onPress={onAsk}
        />
        <Button label={model.dismissLabel} variant="secondary" disabled={busy} onPress={onDismiss} />
      </View>
      {askBlocked ? <Text variant="meta">{askBlocked}</Text> : null}
      <Text variant="meta">{model.macLine}</Text>
      <Problem {...(problem ? { text: problem } : {})} />
    </View>
  );
}

/** The restart message as the phone's transcript draws Markdown: a code span in mono at 500 in `text`, a fenced command in mono. */
function SentMessage({ text }: { text: string }) {
  const theme = useTheme();
  const spans = (list: InlineSpan[]) =>
    list.map((s, i) =>
      s.kind === 'code' ? (
        <Text key={i} variant="secondary" tone="text" style={{ fontFamily: theme.fonts.mono.medium }}>{s.text}</Text>
      ) : (
        <Text key={i} variant="secondary" tone="transcript">{s.text}</Text>
      ),
    );
  return (
    <View style={styles.sentBody}>
      {parseMarkdown(text).map((b, i) =>
        b.kind === 'code' ? (
          <Text key={i} variant="mono" tone="text" selectable>{b.text}</Text>
        ) : b.kind === 'paragraph' ? (
          <Text key={i} variant="secondary" tone="transcript">{spans(b.spans)}</Text>
        ) : null,
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 10 },
  shrink: { flexShrink: 1 },
  limitLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  metaDot: { width: 3, height: 3, borderRadius: 1.5 },
  barBlock: { gap: 5 },
  bar: { height: 4, borderRadius: 2, overflow: 'hidden' },
  barFill: { height: 4, borderRadius: 2 },
  barEnds: { flexDirection: 'row', alignItems: 'center' },
  barText: { fontSize: 10.5 },
  sends: { borderWidth: StyleSheet.hairlineWidth, paddingTop: 9, paddingBottom: 10, paddingHorizontal: 12, gap: 4 },
  sentBody: { gap: 4 },
  sendsNote: { marginTop: 2 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  stack: { gap: 8 },
  row: { flexDirection: 'row', gap: 8 },
  problem: { paddingVertical: 8, paddingHorizontal: 10 },
  errorBox: { borderWidth: StyleSheet.hairlineWidth, paddingVertical: 8, paddingHorizontal: 10 },
  errorScroll: { maxHeight: 132 },
  loading: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 24 },
  files: { paddingVertical: 8, paddingHorizontal: 12, gap: 3 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
