// The plan card: approve the plan, approve it and stop asking before edits, or keep planning with feedback (DESIGN §6.1 plan
// card, PERMISSION_SPEC §C).
//
// One deliberate difference from the Mac. There, "Approve & auto-accept edits" is the primary button and ↵ presses it. Here it is
// the one that is **held**, and "Approve & ask before edits" is the tap: auto-accept means the session stops asking before it
// writes, and on a phone the safer of two approvals should be the easier one to reach.

import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { Text } from '../components/Text';
import { Markdown } from '../components/transcript/Markdown';
import { parseMarkdown } from '../session/markdown';
import { useTheme } from '../theme/ThemeProvider';
import { TextField } from './TextField';
import { HoldToConfirm } from './HoldToConfirm';
import { DANGER_NOTE, HOLD_LABEL } from './danger';
import { keepPlanningDecision, planDecision } from './decisions';
import type { CardBodyProps } from './cardBody';

/** Tall enough to read a plan, short enough that the three answers stay on screen under it. */
const PLAN_MAX_HEIGHT = 280;

export function PlanApproval({ request, busy, answer, planText, feedback }: CardBodyProps) {
  const theme = useTheme();
  const [typed, setTyped] = useState('');
  const plan = planText?.trim() ?? '';
  // The card re-renders on a ticking clock and on every keystroke in the feedback field; the plan itself changes never.
  const blocks = useMemo(() => parseMarkdown(plan), [plan]);
  // The screen's own text box wins when there is one: two fields on screen, only one of which is read, is the kind of thing
  // nobody notices until they have typed into the wrong one.
  const text = feedback ? feedback.text : typed;

  return (
    <View style={styles.body}>
      {plan ? (
        <Card fill="surface" border="borderSoft" radius={theme.radii.input} style={styles.plan}>
          <ScrollView style={{ maxHeight: PLAN_MAX_HEIGHT }} nestedScrollEnabled>
            <Markdown blocks={blocks} />
          </ScrollView>
        </Card>
      ) : (
        // The inbox has no transcript to read the plan from, so it says so rather than showing an empty box.
        <Text variant="secondary">Claude is ready to start. Open the session to read the plan, or approve it from here.</Text>
      )}

      <Text variant="meta" tone="warningText">
        {DANGER_NOTE['auto-accept']}
      </Text>

      <View style={styles.actions}>
        <Button label="Approve & ask before edits" variant="primary" busy={busy} onPress={() => answer(planDecision(request, 'ask'))} />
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
        variant="ghost"
        busy={busy}
        onPress={() => answer(keepPlanningDecision(text))}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 10 },
  plan: { padding: 12 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
