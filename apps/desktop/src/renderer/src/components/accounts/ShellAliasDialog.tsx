// Accounts row menu › "Add shell alias…" (DESIGN §6.7, the B GFAXV shell alias line outside the sign-in flow): previews the exact line
// accounts.installShellAlias appends to the $SHELL rc file (accounts.previewShellAlias) and installs it only after the user confirms.
// Offered for accounts without a shell alias that are not the default profile (plain `claude` already runs that one).

import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Account } from '@shared/models';
import { providerOf, runsOnDriver } from '@shared/providers';
import type { ShellAliasPreview } from '@shared/ipc';
import { api, errorMessage } from '../../lib/api';
import { tildify } from '../../lib/format';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { ConfirmDialog } from '../home/ConfirmDialog';
import { Skeleton } from '../ui/Surfaces';

/** Whether the row menu offers "Add shell alias…" for an account. */
export function canAddShellAlias(a: Pick<Account, 'shellAlias' | 'configDir' | 'provider'>): boolean {
  // A Grok, Copilot or Codex home gets no `claude` alias (§5.6: shell aliases are Claude's in v1).
  return !a.shellAlias && a.configDir !== null && !runsOnDriver(providerOf(a));
}

type PreviewState = { status: 'loading' } | { status: 'ready'; preview: ShellAliasPreview | null } | { status: 'error'; error: string };

export function ShellAliasDialog({ account, onClose }: { account: Account | null; onClose(): void }) {
  const home = useAppStore((s) => s.appInfo?.home);
  // Keep the last account while the dialog animates out.
  const [last, setLast] = useState(account);
  const [state, setState] = useState<PreviewState>({ status: 'loading' });
  const a = account ?? last;
  const id = account?.id;
  const alias = account?.alias;

  useEffect(() => {
    if (account) setLast(account);
  }, [account]);

  useEffect(() => {
    if (!id) return;
    let live = true;
    setState({ status: 'loading' });
    api.accounts.previewShellAlias(id).then(
      (preview) => live && setState({ status: 'ready', preview }),
      (err: unknown) => live && setState({ status: 'error', error: errorMessage(err) }),
    );
    return () => {
      live = false;
    };
  }, [id, alias]);

  const preview = state.status === 'ready' ? state.preview : null;
  const file = preview ? tildify(preview.file, home) : 'your shell file';

  const install = async () => {
    if (!a || !preview || preview.alreadyPresent) return;
    const info = await api.accounts.installShellAlias(a.id);
    const store = useAccountsStore.getState();
    store.applyAccounts(store.accounts.map((x) => (x.id === a.id ? { ...x, shellAlias: info } : x)));
    useAppStore.getState().pushNotice({ level: 'success', message: `Added ${info.name} to ${tildify(info.file, home)}`, detail: 'Open a new terminal to use it.' });
  };

  return (
    <ConfirmDialog
      open={!!account}
      onOpenChange={(o) => !o && onClose()}
      title={a ? `Add a shell alias for ${a.alias}?` : 'Add shell alias'}
      confirmLabel="Add alias"
      confirmDisabled={state.status !== 'ready' || !preview || preview.alreadyPresent}
      onConfirm={install}
    >
      <div className="flex flex-col gap-2.5" data-testid="shell-alias-dialog">
        <p>
          Run <span className="font-mono text-text">{a?.alias}</span> from any terminal to use this account. MuxCode appends one marked line to{' '}
          {file}.
        </p>
        {state.status === 'loading' && <Skeleton height={34} rounded="md" />}
        {state.status === 'error' && (
          <p role="alert" className="selectable text-[12px] text-error-text">
            {state.error}
          </p>
        )}
        {state.status === 'ready' && preview === null && <p className="text-[12px] text-text-3">The default profile needs no alias: plain claude already runs it.</p>}
        {preview?.alreadyPresent && (
          <p className="flex items-center gap-2 text-[12.5px] text-text-2">
            <Check size={13} strokeWidth={2.5} aria-hidden className="text-success" />
            <span>
              <code className="font-mono text-[12px] text-text">{preview.aliasName}</code> is already defined in {file}
            </span>
          </p>
        )}
        {preview && !preview.alreadyPresent && (
          <pre
            className="selectable overflow-x-auto rounded-control border border-border bg-inset px-2.5 py-2 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]"
            aria-label="Line added to your shell file"
          >
            {preview.line}
          </pre>
        )}
      </div>
    </ConfirmDialog>
  );
}
