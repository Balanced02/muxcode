// First launch, step 2: import the detected accounts (B eXacd, generalised to N accounts; DESIGN §6.5).
// One card per candidate: monogram, email, status badge, alias field (prefilled with the proposal, validated against ALIAS_RE and
// uniqueness) and an Import toggle (off for duplicates and profiles that need sign-in). Accounts connected during onboarding
// show as connected cards. "Connect a different account" opens the sign-in dialog; "Use these accounts" imports the selection.

import { AlertTriangle, ArrowLeft, Info, LogIn, Plus } from 'lucide-react';
import type { Account, ScanCandidate } from '@shared/models';
import { ACCOUNT_COLORS } from '@shared/accounts';
import { PROVIDER_CAPS, candidateKeyOf, providerOf, runsOnDriver } from '@shared/providers';
import { useMemo, type FormEvent } from 'react';
import { cn } from '../../lib/cn';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import {
  accountsOutsideScan, candidateMeta, candidateStatus, canImport, draftErrors, originLabel, useSetupStore, type ImportDraft,
} from '../../state/setupStore';
import { useUiStore } from '../../state/uiStore';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Controls';
import { InputField } from '../ui/InputField';
import { Banner } from '../ui/Surfaces';
import { AccountAvatar, StepHeading, useEnterKey, useFocusOnMount } from './parts';

export function ImportStep() {
  const scan = useSetupStore((s) => s.scan);
  const drafts = useSetupStore((s) => s.drafts);
  const importing = useSetupStore((s) => s.importing);
  const importError = useSetupStore((s) => s.importError);
  const importSelected = useSetupStore((s) => s.importSelected);
  const setStep = useSetupStore((s) => s.setStep);
  const accounts = useAccountsStore((s) => s.accounts);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const headingRef = useFocusOnMount<HTMLHeadingElement>();

  const candidates = useMemo(() => scan?.candidates ?? [], [scan]);
  const errors = useMemo(() => draftErrors(drafts, candidates, accounts), [drafts, candidates, accounts]);
  const extra = useMemo(() => accountsOutsideScan(accounts, candidates), [accounts, candidates]);
  const selected = candidates.filter((c) => drafts[c.key]?.import).length;
  const hasErrors = Object.keys(errors).length > 0;
  const total = candidates.length;
  // With a Grok, Copilot or Codex home among them the heading names no one provider.
  const what = candidates.some((c) => runsOnDriver(providerOf(c))) ? '' : 'Claude ';

  useEnterKey(() => void importSelected(), !importing && !hasErrors);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void importSelected();
  };

  const primaryLabel = selected === 0 ? (extra.length > 0 ? 'Continue' : 'Continue without importing') : selected === 1 ? 'Use this account' : 'Use these accounts';

  return (
    <section aria-labelledby="onboarding-import-title" className="flex w-full max-w-[600px] flex-col gap-7 animate-fade-in">
      <StepHeading
        ref={headingRef}
        kicker={total === 1 ? 'Account detected' : `${total} accounts detected`}
        title={<span id="onboarding-import-title">{total === 1 ? `We found an existing ${what}account` : `We found existing ${what}accounts`}</span>}
      >
        Pick the accounts to use and name each one. MuxCode leaves these profiles as they are.
      </StepHeading>

      <form onSubmit={onSubmit} className="flex flex-col gap-7" noValidate>
        <ul className="flex flex-col gap-3" aria-label="Detected accounts">
          {candidates.map((c, i) => {
            const imported = accounts.find((a) => a.id === c.alreadyImportedAccountId || candidateKeyOf(a) === c.key);
            return (
              <CandidateCard
                key={c.key}
                candidate={c}
                candidates={candidates}
                imported={imported}
                draft={drafts[c.key]!}
                error={errors[c.key]}
                color={imported?.color ?? ACCOUNT_COLORS[i % ACCOUNT_COLORS.length]!}
                disabled={importing}
              />
            );
          })}
          {extra.map((a) => <ConnectedCard key={a.id} account={a} />)}
        </ul>

        {importError && (
          <Banner tone="error" title="Couldn't import the accounts">
            <span className="selectable">{importError}</span>
          </Banner>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="ghost" size="lg" icon={Plus} onClick={() => openSignIn()} disabled={importing} className="-ml-3">
            Connect a different account
          </Button>
          <span className="min-w-2 flex-1" />
          <Button variant="ghost" size="lg" icon={ArrowLeft} onClick={() => setStep('discover')} disabled={importing}>
            Back
          </Button>
          <Button type="submit" variant="primary" size="lg" shortcut="↵" loading={importing} disabled={hasErrors}>
            {primaryLabel}
          </Button>
        </div>
      </form>
    </section>
  );
}

interface CandidateCardProps {
  candidate: ScanCandidate;
  candidates: ScanCandidate[];
  /** The account this profile is already imported as (scan id, or the same config dir). */
  imported?: Account;
  draft: ImportDraft;
  error?: string;
  color: string;
  disabled: boolean;
}

function CandidateCard({ candidate: scanned, candidates, imported, draft, error, color, disabled }: CandidateCardProps) {
  const setAlias = useSetupStore((s) => s.setAlias);
  const setImport = useSetupStore((s) => s.setImport);
  const importOne = useSetupStore((s) => s.importOne);
  const drafts = useSetupStore((s) => s.drafts);
  const openSignIn = useUiStore((s) => s.openSignIn);
  const home = useAppStore((s) => s.appInfo?.home);
  // A signed-out profile that was signed in from its card (Sign in → reconnect) is no longer signed out: follow the account.
  const signedInSinceScan = scanned.status === 'needs_signin' && !!imported && imported.status !== 'needs_signin' && imported.status !== 'error';
  const c: ScanCandidate = signedInSinceScan ? { ...scanned, status: imported!.status } : scanned;
  const status = candidateStatus(c, candidates, (key) => drafts[key]?.alias);
  // A Grok or Codex candidate is stat-only until imported (D15): no email yet, so it reads "Grok" or "Codex".
  const candidateProvider = providerOf(c);
  const email = c.identity.email ?? c.authStatus?.email ?? (candidateProvider === 'grok' || candidateProvider === 'codex' ? PROVIDER_CAPS[candidateProvider].name : undefined);
  const importable = canImport(c);
  const on = draft.import;
  const meta = [originLabel(c, home), candidateMeta(c)].filter(Boolean).join(' · ');
  const needsSignIn = c.status === 'needs_signin';

  const signIn = async () => {
    const id = await importOne(c.key);
    if (id) openSignIn({ reloginAccountId: id });
  };

  return (
    <li
      className={cn(
        'flex flex-col rounded-[14px] border bg-surface transition-colors duration-150',
        on ? 'border-border' : 'border-border-soft',
      )}
      data-testid="import-card"
      data-key={c.key}
    >
      <div className="flex items-center gap-4 px-5 pt-[18px] pb-4">
        <AccountAvatar alias={draft.alias} color={color} size={40} className={cn(!on && 'opacity-60')} />
        <div className="min-w-0 flex-1">
          <div className={cn('truncate text-[14px] leading-5 font-semibold', on ? 'text-text' : 'text-text-2')}>{email ?? c.proposedAlias}</div>
          <div className="mt-0.5 truncate text-[12px] leading-4 text-text-2" title={meta}>{meta}</div>
        </div>
        <Badge variant="soft" tone={status.tone}>{status.label}</Badge>
      </div>

      <div className="flex items-start gap-4 border-t border-border-soft px-5 pt-3.5 pb-4">
        <InputField
          label="Alias"
          mono
          className={cn('min-w-0 flex-1 transition-opacity duration-150', !on && 'opacity-60')}
          value={draft.alias}
          disabled={disabled || !on}
          error={on ? error : undefined}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          maxLength={40}
          onChange={(e) => setAlias(c.key, e.target.value)}
        />
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          <span aria-hidden className="text-[12px] leading-[18px] font-medium text-text-2">Import</span>
          <span className="flex h-[38px] items-center">
            <Switch
              checked={on}
              disabled={disabled || !importable}
              onCheckedChange={(v) => setImport(c.key, v)}
              aria-label={`Import ${email ?? c.proposedAlias}`}
            />
          </span>
        </div>
      </div>

      {(needsSignIn || c.warnings.length > 0 || !importable) && (
        <div className="flex flex-col gap-1.5 px-5 pb-4 -mt-1">
          {needsSignIn && (
            <div className="flex items-center gap-2 text-[12px] leading-snug text-text-2">
              <Info size={13} strokeWidth={2} aria-hidden className="shrink-0 text-warning" />
              <span className="min-w-0 flex-1">This profile is signed out. Sign in to use it, or import it now and reconnect it later.</span>
              <Button size="sm" variant="secondary" icon={LogIn} onClick={() => void signIn()} disabled={disabled}>
                Sign in
              </Button>
            </div>
          )}
          {!importable && (
            <p className="flex items-start gap-2 text-[12px] leading-snug text-error-text">
              <AlertTriangle size={13} strokeWidth={2} aria-hidden className="mt-px shrink-0 text-error" />
              <span>MuxCode can't use this profile as it is. See the advanced details on the previous step.</span>
            </p>
          )}
          {c.warnings.map((w) => (
            <p key={w} className="flex items-start gap-2 text-[12px] leading-snug text-text-3">
              <AlertTriangle size={13} strokeWidth={2} aria-hidden className="mt-px shrink-0 text-warning" />
              <span>{w}</span>
            </p>
          ))}
        </div>
      )}
    </li>
  );
}

/** An account connected during onboarding (sign-in), not part of the scan. */
function ConnectedCard({ account }: { account: Account }) {
  return (
    <li className="flex items-center gap-4 rounded-[14px] border border-border bg-surface px-5 py-4" data-testid="import-connected">
      <AccountAvatar alias={account.alias} color={account.color} size={40} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] leading-5 font-semibold text-text">{account.identity.email ?? account.alias}</div>
        <div className="mt-0.5 truncate text-[12px] leading-4 text-text-2">
          <span className="font-mono text-[11.5px]">{account.alias}</span>
          {account.planLabel ? ` · ${account.planLabel}` : ''} · signed in just now
        </div>
      </div>
      <Badge variant="soft" tone="success">Connected</Badge>
    </li>
  );
}
