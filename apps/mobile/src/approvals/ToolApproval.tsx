// The ordinary permission card: what will run, on what, and the three answers (DESIGN §6.1).
//
// The desktop's card, at arm's length: the same verb and mono target, the same diff for an edit, the same "Always allow" only
// when the CLI offered a rule it did not suppress — with two phone-shaped differences. A call that writes, deletes or runs a
// command is **held** rather than tapped (docs/REMOTE.md §3.4), and so is one Claude Code marks to be confirmed deliberately
// (default_to_no, TF 5.5); and the command it would run is shown **in full**, because a held button over an elided command is a
// worse bargain than a tap over a whole one.
//
// The canvas gives the body one shape: the call's own words in a #0A0B0D inset box at radius 8, in Geist Mono, and under it a
// single row of two equal 44 pt buttons — Deny on #1A1C20, the affirmative in clay, or ringed in red and held. The tool's name
// is not repeated here; it is the card's title line (`requestTitle`), which is where the canvas puts it.
//
// A Grok request (ARCHITECTURE §2e, DESIGN §6.22): its deny ends Grok's whole turn (denyEndsTurn, TF 10.5), so Deny carries the note the
// owner typed in the composer below — the Mac sends it as the next message (grok design D26) — and the card says which it will do. Its
// lasting answer is "Allow for this session", offered only for a session-scoped option (D27). A subagent's request says so.

import { useMemo } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { EDIT_TOOLS } from '@shared/transcript/tools';
import { denyEndsTurnLine } from '@shared/permissionRequest';

import { Button } from '../components/Button';
import { Text } from '../components/Text';
import { DiffCard } from '../components/transcript/ToolRows';
import { useTheme } from '../theme/ThemeProvider';
import { HoldToConfirm } from './HoldToConfirm';
import { DANGER_NOTE, HOLD_LABEL, dangerOf, holdReason } from './danger';
import { allowDecision, alwaysAllow, denyDecision } from './decisions';
import type { CardBodyProps } from './cardBody';
import { asToolItem, requestCommand, requestPaths, requestTarget } from './present';

export function ToolApproval({ request, cwd, busy, rules, answer, feedback }: CardBodyProps) {
  const theme = useTheme();
  const danger = dangerOf(request);
  // What Allow is held for: the danger, else a default_to_no request (`deliberate`), which is held without ringing the card red.
  const hold = holdReason(request);
  // Same object while the request is the same one: `DiffCard` memoises on it, and re-parsing a patch per tick is the one
  // expensive thing on this card.
  const tool = useMemo(() => asToolItem(request), [request]);
  const target = requestTarget(request, cwd);
  const paths = requestPaths(request, cwd);
  const command = requestCommand(request);
  const always = alwaysAllow(request, rules);
  // Grok's deny ends the turn: it takes the composer's text as its note (the session screen hands it over as `feedback`).
  const endsTurn = request.denyEndsTurn === true;
  const note = endsTurn ? feedback?.text.trim() || undefined : undefined;

  // The canvas's payload box, and the one place the card says "dangerous" in words rather than in its border: a call that has to
  // be held prints its command in red, so the thing being allowed and the ring around the card agree at a glance.
  const inset = { backgroundColor: theme.colours.terminal, borderRadius: theme.radii.control };
  const payload = danger ? 'error' : 'transcript';

  return (
    <View style={styles.body}>
      {paths.length > 0 ? (
        <View style={[styles.payload, inset]}>
          <ScrollView style={styles.pathList} contentContainerStyle={styles.paths} nestedScrollEnabled>
            {paths.map((path, i) => (
              <Text key={`${path}:${i}`} variant="monoStrong" tone={payload}>
                {path}
              </Text>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {EDIT_TOOLS.has(request.toolName) ? <DiffCard tool={tool} /> : null}

      {/* Scrolls rather than clips: §3.4 asks for the whole command, and a command long enough to need the scroll is also long
          enough to push the answers off a phone screen if it is simply laid out. */}
      {command ? (
        <View style={[styles.payload, inset]}>
          <ScrollView style={styles.commandBox} nestedScrollEnabled>
            <Text variant="monoStrong" tone={payload} selectable style={styles.commandText}>
              {command}
            </Text>
          </ScrollView>
        </View>
      ) : null}

      {/* Neither a command nor a list of files: the call's own target is the payload — "src/cache/store.ts" for an Edit, the URL
          for a fetch. Never both, so the box always holds exactly what is being allowed. */}
      {!command && paths.length === 0 && target ? (
        <View style={[styles.payload, inset]}>
          <Text variant="monoStrong" tone={payload} numberOfLines={2} ellipsizeMode="middle">
            {target}
          </Text>
        </View>
      ) : null}

      {hold ? (
        <Text variant="meta" {...(danger ? { tone: 'errorText' as const } : {})}>
          {DANGER_NOTE[hold]}
        </Text>
      ) : null}

      {request.fromSubagent ? <Text variant="meta">Asked by a subagent of this session.</Text> : null}

      {/* Deny first and on the left, as the canvas draws it: the safe answer is the one the thumb reaches without crossing the
          screen, and the two are the same width so neither reads as the default. */}
      <View style={styles.actions}>
        <Button label="Deny" variant="secondary" size="regular" block busy={busy} onPress={() => answer(denyDecision(note))} />
        {hold ? (
          <HoldToConfirm label={HOLD_LABEL[hold]} block busy={busy} onConfirm={() => answer(allowDecision(), { danger: hold })} />
        ) : (
          <Button label="Allow" variant="primary" size="regular" block busy={busy} onPress={() => answer(allowDecision())} />
        )}
      </View>

      {/* A rule outlives the card, so it never shares the row with the answer that does not: it gets its own full-width line
          under the pair, which is also the only way its own label ("Allow on example.com for this session") fits. */}
      {always.state === 'offer' ? (
        hold ? (
          // A hold again, and the label says so: a rule that outlives the card is the more consequential of the two, so it
          // cannot be the one that looks like an ordinary button.
          <HoldToConfirm
            label={`Hold: ${always.label}`}
            busy={busy}
            onConfirm={() => answer({ behavior: 'allow', updatedPermissions: always.updates }, { danger: hold })}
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

      {always.state === 'locked' ? <Text variant="meta">{always.message}</Text> : null}

      {endsTurn ? (
        <Text variant="meta" {...(note ? { tone: 'warningText' as const } : {})}>
          {denyEndsTurnLine({ note: feedback ? (note ? 'typed' : 'empty') : 'none' })}
        </Text>
      ) : null}
    </View>
  );
}

/** A disabled button still needs a handler; this one is never called. */
const NOTHING = () => {};

const styles = StyleSheet.create({
  body: { gap: 10 },
  payload: { paddingVertical: 10, paddingHorizontal: 12 },
  pathList: { maxHeight: 96 },
  paths: { gap: 2 },
  commandBox: { maxHeight: 160 },
  commandText: { lineHeight: 18 },
  actions: { flexDirection: 'row', gap: 10 },
});
