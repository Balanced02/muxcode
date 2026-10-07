// The plan card: approve the plan, approve it and stop asking before edits, or keep planning with feedback (DESIGN §6.1 plan
// card, PERMISSION_SPEC §C).
//
// One deliberate difference from the Mac. There, "Approve & auto-accept edits" is the primary button and ↵ presses it. Here it is
// the one that is **held**, and "Approve & ask before edits" is the tap: auto-accept means the session stops asking before it
// writes, and on a phone the safer of two approvals should be the easier one to reach. A plan Claude Code marks default_to_no
// (TF 5.5) holds that one too: then neither approval is a tap.
//
// The canvas's plan card is the payload box with the plan in it and a terracotta "Read the full plan" under it. The three
// answers are stacked full width rather than paired in a row, because they are three and their labels are sentences.

import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '../components/Button';
import { Text } from '../components/Text';
import { Markdown } from '../components/transcript/Markdown';
import { parseMarkdown } from '../session/markdown';
import { useTheme } from '../theme/ThemeProvider';
import { TextField } from './TextField';
import { HoldToConfirm } from './HoldToConfirm';
import { DANGER_NOTE, HOLD_LABEL, holdReason } from './danger';
import { keepPlanningDecision, planDecision } from './decisions';
import type { CardBodyProps } from './cardBody';

/** Tall enough to read a plan, short enough that the three answers stay on screen under it. */
const PLAN_MAX_HEIGHT = 280;

export function PlanApproval({ request, busy, answer, planText, feedback, onOpenSession }: CardBodyProps) {
  const theme = useTheme();
  const [typed, setTyped] = useState('');
  const plan = planText?.trim() ?? '';
  // The card re-renders on a ticking clock and on every keystroke in the feedback field; the plan itself changes never.
  const blocks = useMemo(() => parseMarkdown(plan), [plan]);
  // The screen's own text box wins when there is one: two fields on screen, only one of which is read, is the kind of thing
  // nobody notices until they have typed into the wrong one.
  const text = feedback ? feedback.text : typed;
  // A plan Claude Code marks default_to_no (TF 5.5; none has been seen) is approved by holding either way.
  const deliberate = holdReason(request) === 'deliberate';

  return (
    <View style={styles.body}>
      {plan ? (
        <View style={[styles.payload, { backgroundColor: theme.colours.terminal, borderRadius: theme.radii.control }]}>
          <ScrollView style={{ maxHeight: PLAN_MAX_HEIGHT }} nestedScrollEnabled>
            <Markdown blocks={blocks} />
          </ScrollView>
        </View>
      ) : (
        // The inbox has no transcript to read the plan from, so it says so rather than showing an empty box.
        <Text variant="secondary">Claude is ready to start. Open the session to read the plan, or approve it from here.</Text>
      )}

      {/* The canvas's terracotta link, and on this card it is the honest one: the inbox never has the plan text, and even where
          it does the whole of it is in the transcript the card is sitting over. */}
      {onOpenSession ? <Button label="Read the full plan" variant="link" onPress={onOpenSession} style={styles.link} /> : null}

      <Text variant="meta" tone="errorText">
        {DANGER_NOTE['auto-accept']}
      </Text>

      {deliberate ? <Text variant="meta">{DANGER_NOTE.deliberate}</Text> : null}

      <View style={styles.actions}>
        {deliberate ? (
          <HoldToConfirm
            label="Hold to approve & ask before edits"
            busy={busy}
            onConfirm={() => answer(planDecision(request, 'ask'), { danger: 'deliberate' })}
          />
        ) : (
          <Button label="Approve & ask before edits" variant="primary" size="regular" busy={busy} onPress={() => answer(planDecision(request, 'ask'))} />
        )}
        <HoldToConfirm
          label={`${HOLD_LABEL['auto-accept']} & auto-accept`}
          busy={busy}
          onConfirm={() => answer(planDecision(request, 'auto'), { danger: 'auto-accept' })}
        />
      </View>

      {feedback ? null : (
        <TextField
          value={typed}
          onChangeText={setTyped}
          editable={!busy}
          multiline
          minHeight={64}
          placeholder="What should change? (optional)"
          accessibilityLabel="Feedback for Claude"
        />
      )}
      <Button
        label="Keep planning"
        variant="secondary"
        busy={busy}
        onPress={() => answer(keepPlanningDecision(text))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  payload: { paddingVertical: 10, paddingHorizontal: 12 },
  // The bare link hugs the card's left edge: its own 8 pt of padding is pulled back out, so the word starts where the box above
  // it does rather than 8 pt in.
  link: { alignSelf: 'flex-start', marginHorizontal: -8 },
  actions: { gap: 10 },
});
