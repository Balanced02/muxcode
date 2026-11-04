// Start a session in a project, from the phone (ARCHITECTURE §5.8 conversations.create).
//
// Deliberately the short form of the desktop's New Session: a project, an account, and nothing else. The mode comes from the
// Mac's `defaultPermissionMode` and the effort from `defaultEffort`, because those are settings the owner already chose once —
// and because `conversations:create` carries a permission mode through the `permissionMode` guard, so offering bypass here
// would mean explaining two capability gates on a screen whose job is "start something".
//
// A worktree is not offered at all. It needs the `write` capability (it writes branches and a checked-out tree), and a branch
// name typed on a phone is the kind of decision that wants a keyboard and the repository in front of you.

import FolderOpen from 'lucide-react-native/icons/folder-open';
import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';

import { accountAvailability, withSignInLoss } from '@shared/accounts';
import type { Account, AccountUsageState, Project } from '@shared/models';
import { newSessionUnavailable } from '@shared/providers';

import { useTheme } from '../../theme';
import { Text } from '../Text';
import { Button } from '../Button';
import { AccountBadge } from '../AccountBadge';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import type { ControlState } from '../../session/controls';

export interface NewSessionSheetProps {
  open: boolean;
  onClose(): void;
  projects: readonly Project[];
  accounts: readonly Account[];
  usage: readonly AccountUsageState[];
  /** `settings.defaultAccountId`, so the sheet opens on the account the owner already picked for new sessions. */
  defaultAccountId?: string;
  /** The Mac runs Grok sessions (RemoteCatalogue.grokSessions): a Grok account is a choice then; otherwise listed with why. */
  grokSessions?: boolean;
  /** The Mac runs Copilot sessions (RemoteCatalogue.copilotSessions). Absent is off, as grokSessions is. */
  copilotSessions?: boolean;
  /** The Mac runs Codex sessions (RemoteCatalogue.codexSessions). Absent is off, as grokSessions is. */
  codexSessions?: boolean;
  control: ControlState;
  onCreate(projectId: string, accountId: string): Promise<void>;
  onNotice(message: string): void;
  now: number;
}

export function NewSessionSheet({
  open, onClose, projects, accounts, usage, defaultAccountId, grokSessions = false, copilotSessions = false, codexSessions = false, control, onCreate, onNotice, now,
}: NewSessionSheetProps) {
  const theme = useTheme();
  const [projectId, setProjectId] = useState<string | undefined>(undefined);
  const [accountId, setAccountId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    // The most recently opened project, which on a phone is nearly always the one meant: the owner is continuing something.
    const recent = [...projects].sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt))[0];
    setProjectId(recent?.id);
    const project = recent;
    setAccountId(startable(accounts, project?.defaultAccountId, grokSessions, copilotSessions, codexSessions) ?? startable(accounts, defaultAccountId, grokSessions, copilotSessions, codexSessions)
      ?? accounts.find((a) => a.status === 'ready' && !newSessionUnavailable(a, grokSessions, copilotSessions, codexSessions))?.id);
  }, [open, projects, accounts, defaultAccountId, grokSessions, copilotSessions, codexSessions]);

  const project = projects.find((p) => p.id === projectId);
  const allowed = project?.allowedAccountIds;
  const candidates = accounts.filter((a) => !allowed || allowed.includes(a.id));

  const create = () => {
    if (!projectId || !accountId) return;
    setBusy(true);
    onCreate(projectId, accountId)
      .then(onClose)
      .catch((e: unknown) => onNotice(e instanceof Error && e.message ? e.message : 'The session was not created.'))
      .finally(() => setBusy(false));
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New session"
      subtitle="It starts with your Mac's default permission mode and thinking level."
      footer={
        <>
          <Button label="Cancel" variant="ghost" onPress={onClose} />
          <Button
            label="Start"
            variant="primary"
            // Beside a 44 pt Cancel: a 50 pt CTA is for a screen's own single call to action, not for one end of a footer row.
            size="regular"
            block
            busy={busy}
            disabled={!projectId || !accountId || !control.enabled}
            {...(control.enabled ? {} : { disabledReason: control.reason ?? 'Not available from this phone.' })}
            onPress={create}
          />
        </>
      }
    >
      {!control.enabled && control.reason ? <CapabilityNote reason={control.reason} /> : null}

      <Text variant="section">Project</Text>
      {projects.length === 0 ? (
        <Text variant="secondary">No projects yet. Add one on your Mac — choosing a folder needs the Mac's file dialog.</Text>
      ) : (
        projects.map((p) => (
          <OptionRow
            key={p.id}
            title={p.name}
            meta={p.path}
            selected={p.id === projectId}
            leading={<FolderOpen size={17} color={theme.colours.text3} />}
            onPress={() => {
              setProjectId(p.id);
              // A project may restrict its accounts; the current pick can become invalid the moment the project changes.
              setAccountId(startable(accounts, p.defaultAccountId ?? accountId, grokSessions, copilotSessions, codexSessions) ?? startable(accounts, defaultAccountId, grokSessions, copilotSessions, codexSessions));
            }}
          />
        ))
      )}

      <Text variant="section" style={styles.heading}>
        Account
      </Text>
      {candidates.map((a) => {
        // Listed, with why, but no choice while the Mac does not run Grok sessions (ARCHITECTURE §2e).
        const grok = newSessionUnavailable(a, grokSessions, copilotSessions, codexSessions);
        return (
          <OptionRow
            key={a.id}
            title={a.alias}
            // "Disconnected · Sign-in was revoked" when a turn on the Mac found the sign-in dead (ARCHITECTURE §5.6).
            description={withSignInLoss(a, accountAvailability(a, usage.find((u) => u.accountId === a.id), accountId, now).label)}
            selected={a.id === accountId}
            leading={<AccountBadge account={a} size="md" />}
            {...(grok ? { unavailable: grok } : {})}
            onPress={() => setAccountId(a.id)}
          />
        );
      })}
      {allowed && allowed.length < accounts.length ? (
        <Text variant="meta">{`${project?.name ?? 'This project'} only allows some accounts.`}</Text>
      ) : null}
    </Sheet>
  );
}

/** `id` when it names an account a session can start on from here (a Grok one only with `grokSessions`, ARCHITECTURE §2e), else undefined. */
function startable(accounts: readonly Account[], id: string | undefined, grokSessions: boolean, copilotSessions: boolean, codexSessions: boolean): string | undefined {
  const a = id ? accounts.find((x) => x.id === id) : undefined;
  return a && !newSessionUnavailable(a, grokSessions, copilotSessions, codexSessions) ? a.id : undefined;
}

const styles = StyleSheet.create({
  heading: { paddingTop: 8 },
});
