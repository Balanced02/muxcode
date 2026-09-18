// The ordinary permission card: what will run, on what, and the three answers (DESIGN §6.1).
//
// The desktop's card, at arm's length: the same verb and mono target, the same diff for an edit, the same "Always allow" only
// when the CLI offered a rule — with two phone-shaped differences. A call that writes, deletes or runs a command is **held**
// rather than tapped (docs/REMOTE.md §3.4), and the command it would run is shown **in full**, because a held button over an
// elided command is a worse bargain than a tap over a whole one.

import { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { EDIT_TOOLS } from '@shared/transcript/tools';

import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { Text } from '../components/Text';
import { DiffCard } from '../components/transcript/ToolRows';
import { toolIcon } from '../components/transcript/icons';
import { useTheme } from '../theme/ThemeProvider';
import { HoldToConfirm } from './HoldToConfirm';
import { DANGER_NOTE, HOLD_LABEL, dangerOf } from './danger';
import { allowDecision, alwaysAllow, denyDecision } from './decisions';
import type { CardBodyProps } from './cardBody';
import { asToolItem, requestCommand, requestPaths, requestTarget, requestVerb } from './present';

export function ToolApproval({ request, cwd, busy, rules, answer }: CardBodyProps) {
  const theme = useTheme();
  const Icon = toolIcon(request.toolName);
  const danger = dangerOf(request);
  // Same object while the request is the same one: `DiffCard` memoises on it, and re-parsing a patch per tick is the one
  // expensive thing on this card.
  const tool = useMemo(() => asToolItem(request), [request]);
  const target = requestTarget(request, cwd);
  const paths = requestPaths(request, cwd);
  const command = requestCommand(request);
  const always = alwaysAllow(request, rules);

  return (
    <View style={styles.body}>
      <View style={styles.toolRow}>
        <Icon size={12} strokeWidth={2} color={theme.colours.text3} />
        <Text variant="ui" style={[styles.verb, { color: theme.colours.text2 }]} numberOfLines={1}>
          {requestVerb(request)}
        </Text>
        <Text variant="mono" tone="text3" style={styles.target} numberOfLines={1} ellipsizeMode="middle">
          {target}
        </Text>
      </View>

      {paths.length > 0 ? (
        <Card fill="terminal" border="borderSoft" radius={theme.radii.input}>
          <ScrollView style={styles.pathList} contentContainerStyle={styles.paths} nestedScrollEnabled>
            {paths.map((path, i) => (
              <Text key={`${path}:${i}`} variant="mono" tone="text2" style={styles.pathLine}>
                {path}
              </Text>
            ))}
          </ScrollView>
        </Card>
      ) : null}

      {EDIT_TOOLS.has(request.toolName) ? <DiffCard tool={tool} /> : null}

      {/* Scrolls rather than clips: §3.4 asks for the whole command, and a command long enough to need the scroll is also long
          enough to push the answers off a phone screen if it is simply laid out. */}
      {command ? (
        <Card fill="terminal" border="borderSoft" radius={theme.radii.input}>
          <ScrollView style={styles.commandBox} contentContainerStyle={styles.command} nestedScrollEnabled>
            <Text variant="mono" tone="text2" selectable style={styles.commandText}>
              {command}
            </Text>
          </ScrollView>
        </Card>
      ) : null}

      {danger ? (
        <Text variant="meta" tone="warningText">
          {DANGER_NOTE[danger]}
        </Text>
      ) : null}

      <View style={styles.actions}>
        {danger ? (
          <HoldToConfirm label={HOLD_LABEL[danger]} busy={busy} onConfirm={() => answer(allowDecision(), { danger })} />
        ) : (
          <Button label="Allow" variant="primary" busy={busy} onPress={() => answer(allowDecision())} />
        )}

        {always.state === 'offer' ? (
          danger ? (
            // Two holds side by side, and the second says so: a rule that outlives the card is the more consequential of the
            // two, so it cannot be the one that looks like an ordinary button. The suggestion's own label follows the prefix
            // because it may name a site ("Allow on example.com for this session").
            <HoldToConfirm
              label={`Hold: ${always.label}`}
              busy={busy}
              onConfirm={() => answer({ behavior: 'allow', updatedPermissions: always.updates }, { danger })}
            />
          ) : (
            <Button label={always.label} busy={busy} onPress={() => answer({ behavior: 'allow', updatedPermissions: always.updates })} />
          )
        ) : null}

        {/* A locked "Always allow" is still drawn, disabled, with the Mac's own sentence under the row — the same shape the mode
            sheet uses for bypass. Hiding it would leave the owner guessing why the phone is missing something the Mac has. */}
        {always.state === 'locked' ? (
          <Button label={always.label} disabled disabledReason={always.message} onPress={NOTHING} />
        ) : null}

        <Button label="Deny" variant="ghost" busy={busy} onPress={() => answer(denyDecision())} />
      </View>

      {always.state === 'locked' ? <Text variant="meta">{always.message}</Text> : null}
    </View>
  );
}

/** A disabled button still needs a handler; this one is never called. */
const NOTHING = () => {};

const styles = StyleSheet.create({
  body: { gap: 10 },
  toolRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  verb: { fontSize: 11.5, flexShrink: 0 },
  target: { flex: 1, minWidth: 0 },
  pathList: { maxHeight: 96 },
  paths: { padding: 8, gap: 2 },
  pathLine: { fontSize: 11 },
  commandBox: { maxHeight: 160 },
  command: { padding: 10 },
  commandText: { fontSize: 11.5, lineHeight: 18 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
