// The session's own actions: rename, continue on another account, archive (ARCHITECTURE §5.8, DESIGN §6.1 header).
//
// Grouped in one sheet rather than spread across the header, because a phone header holds a back button, a title and one more
// thing — and the one more thing should be "everything else", not an arbitrary two of five.
//
// Archive asks twice. It is not destructive (the transcript, the worktree and the session's record all survive), but it is the
// action that makes a session disappear from the list this app is mostly used to read. Undoing it is Settings › Archived sessions
// on this phone, or Settings › Storage on the Mac (ARCHITECTURE §5.8c), and the second pane names one of those rather than "your
// Mac": an archived session is in no other list, so "somewhere on the Mac" is not an answer. It also says that the session stops
// taking prompts, because archiving makes it read-only and this app's own composer refuses with the Mac's own sentence until it
// is restored (`ARCHIVED_MESSAGE` in composer/queue.ts, REMOTE.md §3.3).

import Archive from 'lucide-react-native/icons/archive';
import PencilLine from 'lucide-react-native/icons/pencil-line';
import Repeat from 'lucide-react-native/icons/repeat';
import { useEffect, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { useTheme } from '../../theme';
import { Text } from '../Text';
import { Button } from '../Button';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import type { SessionControls } from '../../session/controls';

export interface SessionMenuProps {
  open: boolean;
  onClose(): void;
  title: string;
  controls: SessionControls;
  onRename(next: string): Promise<void>;
  onArchive(): Promise<void>;
  onSwitchAccount(): void;
  onNotice(message: string): void;
}

type Pane = 'menu' | 'rename' | 'archive';

export function SessionMenu({ open, onClose, title, controls, onRename, onArchive, onSwitchAccount, onNotice }: SessionMenuProps) {
  const theme = useTheme();
  const [pane, setPane] = useState<Pane>('menu');
  const [draft, setDraft] = useState(title);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPane('menu');
    setDraft(title);
    setBusy(false);
  }, [open, title]);

  const run = (work: () => Promise<void>, done?: () => void) => {
    setBusy(true);
    work()
      .then(() => {
        onClose();
        done?.();
      })
      .catch((e: unknown) => onNotice(e instanceof Error && e.message ? e.message : 'Your Mac did not answer.'))
      .finally(() => setBusy(false));
  };

  if (pane === 'rename') {
    const next = draft.trim();
    return (
      <Sheet
        open={open}
        onClose={onClose}
        title="Rename session"
        subtitle="A renamed session keeps its title: MuxCode stops auto-titling it (titleSource 'user')."
        footer={
          <>
            <Button label="Cancel" variant="ghost" onPress={() => setPane('menu')} />
            <Button
              label="Rename"
              variant="primary"
              block
              busy={busy}
              disabled={next === '' || next === title}
              disabledReason={next === '' ? 'A session needs a title.' : 'That is already the title.'}
              onPress={() => run(() => onRename(next))}
            />
          </>
        }
      >
        <TextInput
          value={draft}
          onChangeText={setDraft}
          autoFocus
          accessibilityLabel="Session title"
          placeholder="Session title"
          placeholderTextColor={theme.colours.text3}
          style={[
            styles.input,
            theme.type.ui,
            { color: theme.colours.text, backgroundColor: theme.colours.surface, borderColor: theme.colours.inputBorder, borderRadius: theme.radii.input },
          ]}
        />
      </Sheet>
    );
  }

  if (pane === 'archive') {
    return (
      <Sheet
        open={open}
        onClose={onClose}
        title="Archive this session?"
        footer={
          <>
            <Button label="Keep it" variant="ghost" onPress={() => setPane('menu')} />
            <Button label="Archive" variant="danger" block busy={busy} onPress={() => run(onArchive)} />
          </>
        }
      >
        <Text variant="secondary">
          It leaves the Sessions list and stops. The transcript, the working tree and anything the session created all stay exactly
          where they are. Bringing it back is Settings › Archived sessions here, or Settings › Storage on your Mac — and until
          then this session won't take prompts, here or there.
        </Text>
      </Sheet>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title="Session" subtitle={title}>
      <OptionRow
        role="button"
        title="Rename"
        description="Give this session a title of your own."
        leading={<PencilLine size={17} color={theme.colours.text3} />}
        {...(controls.rename.enabled ? {} : { unavailable: controls.rename.reason ?? 'Not available from this phone.' })}
        onPress={() => setPane('rename')}
      />
      <OptionRow
        role="button"
        title="Continue on another account"
        description="Move this session to another account — the reason this app exists."
        leading={<Repeat size={17} color={theme.colours.text3} />}
        {...(controls.switchAccount.enabled ? {} : { unavailable: controls.switchAccount.reason ?? 'Not available from this phone.' })}
        onPress={() => {
          onClose();
          onSwitchAccount();
        }}
      />
      <OptionRow
        role="button"
        title="Archive"
        description="Take it out of the list without deleting anything."
        leading={<Archive size={17} color={theme.colours.text3} />}
        {...(controls.archive.enabled ? {} : { unavailable: controls.archive.reason ?? 'Not available from this phone.' })}
        onPress={() => setPane('archive')}
      />
      {/* `conversations:remove` is behind `write` and is not offered here at all: it drops MuxCode's record of the session, and
          a phone is the wrong place for the one action in this list that cannot be undone from either machine. */}
      {!controls.remove.enabled && controls.remove.cap ? (
        <View style={styles.note}>
          <CapabilityNote reason="Removing a session's record from MuxCode is done at your Mac." />
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  input: { minHeight: 44, paddingHorizontal: 12, paddingVertical: 10, borderWidth: StyleSheet.hairlineWidth },
  note: { paddingTop: 4 },
});
