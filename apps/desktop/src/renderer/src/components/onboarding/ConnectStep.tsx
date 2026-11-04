// First launch, step 3: "Connect your Claude accounts" (B ry65w; DESIGN §6.5, empty/error states from B NR8vN).
// The connected accounts (status from accountAvailability), "Connect another account" → SignInDialog, and Finish setup →
// setup.completeOnboarding → #/home. With a grok found (AppInfo.grokBinary with a path) "Connect a Grok account" opens the
// sign-in dialog's Grok variant (device code, DESIGN §6.5).

import { ArrowLeft, Plug, Plus, RotateCw, UserPlus } from 'lucide-react';
import type { Account } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { cn } from '../../lib/cn';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useSetupStore } from '../../state/setupStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { Button } from '../ui/Button';
import { Banner, EmptyState, Skeleton } from '../ui/Surfaces';
import { AccountAvatar, StepHeading, useEnterKey, useFocusOnMount } from './parts';

export function ConnectStep() {
  const accounts = useAccountsStore((s) => s.accounts);
  const accountsStatus = useAccountsStore((s) => s.status);
  const accountsError = useAccountsStore((s) => s.error);
  const reloadAccounts = useAccountsStore((s) => s.load);
  const hasCandidates = useSetupStore((s) => (s.scan?.candidates.length ?? 0) > 0);
  const finishing = useSetupStore((s) => s.finishing);
  const finishError = useSetupStore((s) => s.finishError);
  const finish = useSetupStore((s) => s.finish);
  const setStep = useSetupStore((s) => s.setStep);
  const navigate = useUiStore((s) => s.navigate);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const grokReady = useAppStore((s) => !!s.appInfo?.grokBinary?.path);
  const copilotReady = useAppStore((s) => !!s.appInfo?.copilotBinary?.path);
  const codexReady = useAppStore((s) => !!s.appInfo?.codexBinary?.path);
  const headingRef = useFocusOnMount<HTMLHeadingElement>();

  const onFinish = async () => {
    if (await finish()) navigate({ name: 'home' }, { replace: true });
  };
  useEnterKey(() => void onFinish(), !finishing);

  const loading = accountsStatus === 'loading' && accounts.length === 0;

  return (
    <section aria-labelledby="onboarding-connect-title" className="flex w-full max-w-[600px] flex-col gap-6 animate-fade-in">
      <StepHeading ref={headingRef} title={<span id="onboarding-connect-title">Connect your Claude accounts</span>}>
        Add the accounts you use for personal, work or other authorised environments.
      </StepHeading>

      {accountsStatus === 'error' && accounts.length === 0 ? (
        <div className="rounded-[14px] border border-border-soft bg-surface">
          <EmptyState
            size="sm"
            tone="error"
            icon={UserPlus}
            title="Couldn't load your accounts"
            action={<Button variant="secondary" icon={RotateCw} onClick={() => void reloadAccounts()}>Try again</Button>}
          >
            <span className="selectable font-mono text-[11px]">{accountsError}</span>
          </EmptyState>
        </div>
      ) : loading ? (
        <div className="flex flex-col gap-4 rounded-[14px] border border-border-soft bg-surface px-4 py-4" aria-busy="true" aria-label="Loading accounts">
          {[0, 1].map((i) => (
            <div key={i} className="flex items-center gap-3">
              <Skeleton width={28} height={28} rounded="full" />
              <div className="flex flex-1 flex-col gap-1.5">
                <Skeleton width={120} height={11} />
                <Skeleton width={180} height={9} />
              </div>
            </div>
          ))}
        </div>
      ) : accounts.length === 0 ? (
        <div className="rounded-[14px] border border-border-soft bg-surface" data-testid="connect-empty">
          <EmptyState
            icon={UserPlus}
            className="py-9"
            action={
              <span className="flex items-center gap-2.5">
                <Button variant="primary" icon={Plus} onClick={() => openSignIn()}>Add account</Button>
                {grokReady && <Button variant="secondary" icon={Plus} onClick={() => openSignIn({ provider: 'grok' })}>Add Grok account</Button>}
                {copilotReady && <Button variant="secondary" icon={Plus} onClick={() => openSignIn({ provider: 'copilot' })}>Add Copilot account</Button>}
                {codexReady && <Button variant="secondary" icon={Plus} onClick={() => openSignIn({ provider: 'codex' })}>Add Codex account</Button>}
              </span>
            }
          >
            Connect a Claude account to start working with Claude. You can add a separate work or personal identity at any time.
          </EmptyState>
        </div>
      ) : (
        <>
          <ul className="flex flex-col rounded-[14px] border border-border-soft bg-surface px-4 py-1" aria-label="Connected accounts">
            {accounts.map((a) => <ConnectedRow key={a.id} account={a} />)}
          </ul>
          <button
            type="button"
            onClick={() => openSignIn()}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-modal border border-border text-[13px] font-semibold text-text-2 transition-colors duration-150 hover:border-border-strong hover:bg-surface hover:text-text"
          >
            <Plus size={15} strokeWidth={2} aria-hidden />
            Connect another account
          </button>
          {grokReady && (
            <button
              type="button"
              onClick={() => openSignIn({ provider: 'grok' })}
              className="-mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-modal border border-border text-[13px] font-semibold text-text-2 transition-colors duration-150 hover:border-border-strong hover:bg-surface hover:text-text"
            >
              <Plus size={15} strokeWidth={2} aria-hidden />
              Connect a Grok account
            </button>
          )}
          {copilotReady && (
            <button
              type="button"
              onClick={() => openSignIn({ provider: 'copilot' })}
              className="-mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-modal border border-border text-[13px] font-semibold text-text-2 transition-colors duration-150 hover:border-border-strong hover:bg-surface hover:text-text"
            >
              <Plus size={15} strokeWidth={2} aria-hidden />
              Connect a Copilot account
            </button>
          )}
          {codexReady && (
            <button
              type="button"
              onClick={() => openSignIn({ provider: 'codex' })}
              className="-mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-modal border border-border text-[13px] font-semibold text-text-2 transition-colors duration-150 hover:border-border-strong hover:bg-surface hover:text-text"
            >
              <Plus size={15} strokeWidth={2} aria-hidden />
              Connect a Codex account
            </button>
          )}
          {accounts.length === 1 && (
            <p className="-mt-2 text-center text-[12px] text-text-3">
              Connect another authorised Claude account when you need a separate work or personal identity.
            </p>
          )}
        </>
      )}

      <p className="text-[12px] text-text-3">Each account stays separate. MuxCode never displays credentials.</p>

      {finishError && (
        <Banner tone="error" title="Couldn't finish setup">
          <span className="selectable">{finishError}</span>
        </Banner>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <Button variant="ghost" size="lg" icon={ArrowLeft} onClick={() => setStep(hasCandidates ? 'import' : 'discover')} disabled={finishing} className="-ml-3">
          Back
        </Button>
        <span className="min-w-2 flex-1" />
        {accounts.length === 0 && <span className="text-[12px] text-text-3">You can add accounts later in Accounts.</span>}
        <Button variant="primary" size="lg" shortcut="↵" loading={finishing} onClick={() => void onFinish()}>
          {accounts.length === 0 ? 'Skip for now' : 'Finish setup'}
        </Button>
      </div>
    </section>
  );
}

function ConnectedRow({ account }: { account: Account }) {
  const usage = useUsageStore((s) => s.states[account.id]);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const availability = accountAvailability(account, usage);
  const disconnected = availability.kind === 'disconnected';
  const tone = availability.kind === 'available' ? 'text-success' : availability.kind === 'disconnected' || availability.kind === 'limited' || availability.kind === 'near_limit' || availability.kind === 'overridden' ? 'text-warning' : 'text-text-3';
  const mcp = account.mcpServers ?? [];

  return (
    <li className="flex flex-col border-b border-border-soft py-1 last:border-b-0" data-testid="connect-row">
      <div
        className={cn('flex items-center gap-3 rounded-control px-2 py-2.5', disconnected && 'my-1 ring-1 ring-warning/60 light:ring-[color-mix(in_srgb,var(--mux-warning)_45%,var(--mux-border))]')}
        title={disconnected ? `${account.alias} needs to be connected again before it can run new sessions.` : undefined}
      >
        <AccountAvatar alias={account.alias} color={account.color} size={28} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-mono text-[13px] leading-5 font-semibold text-text">{account.alias}</div>
          <div className="truncate text-[12px] leading-4 text-text-2">
            {disconnected ? 'Sign in again to run new sessions' : (account.identity.email ?? account.planLabel ?? '')}
          </div>
        </div>
        {mcp.length > 0 && !disconnected && (
          <span
            className="hidden h-[21px] max-w-[190px] shrink items-center gap-[5px] rounded-chip border border-border px-[7px] text-[10.5px] text-text-2 sm:inline-flex"
            title={mcp.map((m) => m.name).join(', ')}
          >
            <Plug size={11} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />
            <span className="truncate">{`${mcp.length} MCP · ${mcp.map((m) => m.name).join(', ')}`}</span>
          </span>
        )}
        <span className={cn('shrink-0 text-[12px] font-medium', tone)}>{availability.label}</span>
        {disconnected && (
          <Button size="sm" variant="primary" onClick={() => openSignIn({ reloginAccountId: account.id })}>
            Reconnect
          </Button>
        )}
      </div>
    </li>
  );
}
