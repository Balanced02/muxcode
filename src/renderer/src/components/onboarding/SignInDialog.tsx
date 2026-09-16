// OAuth sign-in dialog (DESIGN §6.5; B ry65w modal, B GFAXV). Mounted by App from uiStore.signIn. Flow (state/setupStore.ts
// useSignInStore): explain (email hint, SSO) → waiting (accounts.beginLogin, live status from login.changed, open/copy the link,
// paste a code) → Name this account (alias + optional shell alias; skipped for a relogin) → success. Errors offer Retry.
// `namingAccountId` opens straight at Name this account for an account whose naming a reload or restart interrupted.
// Claude Code's own `auth login` does the sign-in (TF 1.8); MuxCode never sees passwords or tokens.

import {
  AlertTriangle, ArrowLeft, Check, ChevronRight, CircleAlert, CircleCheck, Copy, ExternalLink, Info, RotateCw, ShieldCheck,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { accountMonogram } from '@shared/accounts';
import { cn } from '../../lib/cn';
import { useAccount, useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import {
  ALIAS_EXAMPLES, isLoginEnded, loginStatusText, otherAliases, tildify, useSignInStore, validateAlias,
} from '../../state/setupStore';
import { Button } from '../ui/Button';
import { Checkbox, Switch } from '../ui/Controls';
import { Dialog } from '../ui/Dialog';
import { InputField } from '../ui/InputField';
import { Spinner } from '../ui/Spinner';

export interface SignInDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Re-login an existing (disconnected) account instead of adding a new one. */
  reloginAccountId?: string;
  /**
   * Open straight at Name this account for a connected account whose naming was never answered (Account.needsNaming): a resumed
   * onboarding or the Accounts page banner. Ignored with `reloginAccountId`.
   */
  namingAccountId?: string;
  /**
   * Called with the connected account id once the account is connected and the user leaves the flow (Done on the success step,
   * or closing the dialog after the sign-in succeeded). Callers may close the dialog from it.
   */
  onSuccess?(accountId: string): void;
}

export function SignInDialog({ open, onOpenChange, reloginAccountId, namingAccountId, onSuccess }: SignInDialogProps) {
  const step = useSignInStore((s) => s.step);
  const relogin = useAccount(reloginAccountId);
  const wasOpen = useRef(false);

  // A fresh flow each time the dialog opens (or is re-targeted), before paint. Closing it from outside, re-targeting it while
  // open (the attempt belongs to the previous account) and unmounting it while open all cancel a running attempt first.
  // Only these props (primitives) reset the flow: store updates and events never do, so no step closes or restarts by itself.
  useLayoutEffect(() => {
    const store = useSignInStore.getState();
    if (wasOpen.current) void store.cancel();
    if (open) {
      store.reset({
        reloginAccountId, namingAccountId, emailHint: useAccountsStore.getState().accounts.find((a) => a.id === reloginAccountId)?.identity.email,
      });
    }
    wasOpen.current = open;
  }, [open, reloginAccountId, namingAccountId]);
  useEffect(
    () => () => {
      if (wasOpen.current) void useSignInStore.getState().cancel();
    },
    [],
  );

  const close = () => {
    const s = useSignInStore.getState();
    const connected = s.step === 'naming' || s.step === 'success' ? s.accountId : undefined;
    if (!connected) void s.cancel();
    // Leaving Name this account (Skip, Esc) keeps the proposed alias: tell main, so a reload doesn't ask again.
    if (s.step === 'naming') void s.skipNaming();
    if (connected) onSuccess?.(connected);
    onOpenChange(false);
  };

  const title =
    step === 'naming' ? 'Name this account'
      : step === 'success' ? (relogin ? `${relogin.alias} reconnected` : 'Account connected')
        : step === 'error' ? "Sign-in didn't finish"
          : relogin ? `Reconnect ${relogin.alias}`
            : step === 'waiting' ? 'Finish signing in' : 'Connect a Claude account';

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(true) : close())}
      // A stray click on the window behind must not cancel a sign-in that is waiting for the browser, or skip Name this account
      // (e.g. the click that focuses the window after signing in); Cancel, Skip and Esc still close.
      onPointerDownOutside={(e) => {
        if (step === 'waiting' || step === 'naming') e.preventDefault();
      }}
      title={title}
      width={480}
      placement="center"
    >
      <div className="flex flex-col p-7" data-testid="signin-dialog" data-step={step}>
        {step === 'intro' && <IntroStep relogin={relogin?.alias} onCancel={close} />}
        {step === 'waiting' && <WaitingStep relogin={relogin?.alias} onCancel={close} />}
        {step === 'naming' && <NamingStep onSkip={close} />}
        {step === 'success' && <SuccessStep relogin={!!reloginAccountId} onDone={close} />}
        {step === 'error' && <ErrorStep relogin={!!reloginAccountId} onCancel={close} />}
      </div>
    </Dialog>
  );
}

function Header({ title, children }: { title: ReactNode; children?: ReactNode }) {
  // The dialog's accessible name comes from Dialog's (screen-reader) title; this is the visible copy of it.
  return (
    <div className="mb-[22px] flex flex-col gap-1.5">
      <div aria-hidden className="text-[19px] leading-6 font-semibold tracking-[-0.01em] text-text">{title}</div>
      {children && <div className="text-[13px] leading-[1.5] text-text-2 [overflow-wrap:anywhere]">{children}</div>}
    </div>
  );
}

function Actions({ children, align = 'end', className }: { children: ReactNode; align?: 'end' | 'between' | 'center'; className?: string }) {
  const justify = align === 'between' ? 'justify-between' : align === 'center' ? 'justify-center' : 'justify-end';
  return <div className={cn('mt-6 flex items-center gap-2.5', justify, className)}>{children}</div>;
}

function Note({ icon: Icon = Info, tone = 'neutral', children }: { icon?: typeof Info; tone?: 'neutral' | 'warning'; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex items-start gap-2.5 rounded-input border px-3 py-2.5 text-[12px] leading-[1.5]',
        tone === 'warning' ? 'border-warning-border bg-warning-soft text-text-2' : 'border-border bg-surface-2/60 text-text-2',
      )}
    >
      <Icon size={14} strokeWidth={2} aria-hidden className={cn('mt-px shrink-0', tone === 'warning' ? 'text-warning' : 'text-text-3')} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

// ---- explain ---------------------------------------------------------------------------------------------------------

function IntroStep({ relogin, onCancel }: { relogin?: string; onCancel(): void }) {
  const emailHint = useSignInStore((s) => s.emailHint);
  const emailError = useSignInStore((s) => s.emailError);
  const sso = useSignInStore((s) => s.sso);
  const setEmailHint = useSignInStore((s) => s.setEmailHint);
  const setSso = useSignInStore((s) => s.setSso);
  const begin = useSignInStore((s) => s.begin);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void begin();
  };

  return (
    <form onSubmit={onSubmit} noValidate>
      <Header title={relogin ? `Reconnect ${relogin}` : 'Connect a Claude account'}>
        {relogin
          ? `Sign in again to reconnect ${relogin}. Its sessions, settings and MCP servers stay as they are.`
          : 'MuxCode creates a separate Claude Code profile for this account and runs Claude Code’s own sign-in for it.'}
      </Header>
      <div className="flex flex-col gap-4">
        <InputField
          label="Email"
          labelAside="optional"
          type="email"
          inputMode="email"
          autoComplete="off"
          spellCheck={false}
          placeholder="name@example.com"
          value={emailHint}
          onChange={(e) => setEmailHint(e.target.value)}
          hint="Prefills the sign-in page on claude.ai."
          error={emailError}
          autoFocus
        />
        <Switch
          checked={sso}
          onCheckedChange={setSso}
          label="Use single sign-on (SSO)"
          description="For organisations that sign in through their identity provider."
        />
        <Note icon={ShieldCheck}>
          Sign-in happens on claude.ai in your browser through Anthropic&apos;s own flow. MuxCode never sees your password or tokens.
        </Note>
      </div>
      <Actions>
        <Button variant="secondary" size="lg" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" size="lg" shortcut="↵">Continue</Button>
      </Actions>
    </form>
  );
}

// ---- waiting ---------------------------------------------------------------------------------------------------------

function WaitingStep({ relogin, onCancel }: { relogin?: string; onCancel(): void }) {
  const attempt = useSignInStore((s) => s.attempt);
  const starting = useSignInStore((s) => s.starting);
  const emailHint = useSignInStore((s) => s.emailHint);
  const copied = useSignInStore((s) => s.copied);
  const actionError = useSignInStore((s) => s.actionError);
  const openUrl = useSignInStore((s) => s.openUrl);
  const copyLink = useSignInStore((s) => s.copyLink);
  const home = useAppStore((s) => s.appInfo?.home);
  const url = attempt?.url;
  const needsCode = attempt?.state === 'awaiting_code';
  const verifying = attempt?.state === 'verifying';
  const openRef = useRef<HTMLButtonElement>(null);

  // The link arrives a moment after the step appears: move focus to "Open sign-in page" unless the user already went elsewhere.
  useEffect(() => {
    if (!url) return;
    const active = document.activeElement;
    if (!active || active === document.body || active.getAttribute('role') === 'dialog') {
      openRef.current?.focus();
    }
  }, [url]);

  return (
    <div>
      <Header title={relogin ? `Reconnect ${relogin}` : 'Finish signing in'}>
        Open the sign-in page, sign in{emailHint.trim() ? <> as <span className="text-text">{emailHint.trim()}</span></> : ''} and approve access. This window updates by itself.
      </Header>

      <div className="flex flex-col gap-4">
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-3 rounded-input border border-border bg-surface-2 px-3.5 py-3"
          data-testid="signin-status"
          data-state={attempt?.state ?? 'starting'}
        >
          <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-control', needsCode ? 'bg-warning-soft text-warning' : 'bg-primary-soft text-primary')}>
            {needsCode ? <AlertTriangle size={14} strokeWidth={2} aria-hidden /> : <Spinner size={14} />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] leading-5 font-medium text-text">{starting && !attempt ? loginStatusText(undefined) : loginStatusText(attempt)}</div>
            {attempt?.configDir && (
              <div className="truncate font-mono text-[11px] leading-4 text-text-3" title={attempt.configDir}>
                Profile {tildify(attempt.configDir, home)}
              </div>
            )}
          </div>
        </div>

        <Note icon={Info}>
          Already signed in to claude.ai with a different account? Copy the link into a private window or another browser profile, so
          this sign-in uses the right account.
        </Note>

        <PasteCode />

        {actionError && (
          <p role="alert" className="flex items-start gap-2 text-[12px] text-error-text">
            <CircleAlert size={13} strokeWidth={2} aria-hidden className="mt-px shrink-0 text-error" />
            <span className="selectable">{actionError}</span>
          </p>
        )}
      </div>

      <Actions align="between">
        <Button variant="ghost" size="lg" onClick={onCancel} className="-ml-3">Cancel</Button>
        <span className="flex items-center gap-2.5">
          <Button variant="secondary" size="lg" icon={copied ? Check : Copy} disabled={!url || verifying} onClick={() => void copyLink()}>
            {copied ? 'Copied' : 'Copy link'}
          </Button>
          <Button ref={openRef} variant="primary" size="lg" icon={ExternalLink} loading={!url && !verifying} disabled={!url || verifying} onClick={() => void openUrl()}>
            Open sign-in page
          </Button>
        </span>
      </Actions>
    </div>
  );
}

function PasteCode() {
  const pasteOpen = useSignInStore((s) => s.pasteOpen);
  const setPasteOpen = useSignInStore((s) => s.setPasteOpen);
  const code = useSignInStore((s) => s.code);
  const setCode = useSignInStore((s) => s.setCode);
  const codeError = useSignInStore((s) => s.codeError);
  const codeSubmitting = useSignInStore((s) => s.codeSubmitting);
  const submitCode = useSignInStore((s) => s.submitCode);
  const attempt = useSignInStore((s) => s.attempt);
  const disabled = !attempt || isLoginEnded(attempt.state) || attempt.state === 'starting' || attempt.state === 'verifying';

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitCode();
  };

  return (
    <div className="flex flex-col gap-2.5">
      <button
        type="button"
        aria-expanded={pasteOpen}
        aria-controls="signin-paste-code"
        onClick={() => setPasteOpen(!pasteOpen)}
        className="group -ml-1 inline-flex w-fit items-center gap-1.5 rounded-chip px-1 py-0.5 text-[12px] font-medium text-text-2 transition-colors duration-150 hover:text-text"
      >
        <ChevronRight size={13} strokeWidth={2} aria-hidden className={cn('text-text-3 transition-transform duration-150', pasteOpen && 'rotate-90')} />
        Paste code instead
      </button>
      {pasteOpen && (
        <form id="signin-paste-code" onSubmit={onSubmit} className="flex flex-col gap-2 animate-fade-in" noValidate>
          <p className="text-[12px] leading-[1.5] text-text-3">
            If the browser shows a code instead of returning here, paste the whole code.
          </p>
          <div className="flex items-start gap-2">
            <InputField
              aria-label="Sign-in code"
              mono
              className="min-w-0 flex-1"
              placeholder="Paste the code from the browser"
              inputClassName="placeholder:font-sans placeholder:text-[12.5px]"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              error={codeError}
              disabled={disabled}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
            <Button type="submit" variant="secondary" size="lg" loading={codeSubmitting} disabled={disabled || !code.trim()}>
              Submit
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---- Name this account (B GFAXV) -------------------------------------------------------------------------------------

function NamingStep({ onSkip }: { onSkip(): void }) {
  const accountId = useSignInStore((s) => s.accountId);
  const alias = useSignInStore((s) => s.alias);
  const setAlias = useSignInStore((s) => s.setAlias);
  const installAlias = useSignInStore((s) => s.installAlias);
  const setInstallAlias = useSignInStore((s) => s.setInstallAlias);
  const preview = useSignInStore((s) => s.preview);
  const loadPreview = useSignInStore((s) => s.loadPreview);
  const saving = useSignInStore((s) => s.saving);
  const namingError = useSignInStore((s) => s.namingError);
  const saveName = useSignInStore((s) => s.saveName);
  const account = useAccount(accountId);
  const accounts = useAccountsStore((s) => s.accounts);
  const offerShellAliases = useAppStore((s) => s.settings?.offerShellAliases ?? true);
  const home = useAppStore((s) => s.appInfo?.home);

  const taken = otherAliases(accounts, accountId);
  const aliasError = alias ? validateAlias(alias, taken) : undefined;
  const email = account?.identity.email;

  // The preview follows the alias as it is typed (debounced), so the mono line always shows what would be appended.
  useEffect(() => {
    if (!accountId || !offerShellAliases) return;
    const t = setTimeout(() => void loadPreview(), 160);
    return () => clearTimeout(t);
  }, [accountId, alias, offerShellAliases, loadPreview]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void saveName();
  };

  const file = preview ? tildify(preview.file, home) : '~/.zshrc';
  const showShellAlias = offerShellAliases && preview !== null && account?.configDir !== null;

  return (
    <form onSubmit={onSubmit} noValidate>
      <Header title="Name this account">
        {email ? <span className="selectable">{email}</span> : account?.planLabel ?? 'Signed in'}
      </Header>
      <div className="flex flex-col gap-[18px]">
        <InputField
          label="Alias"
          mono
          value={alias}
          onChange={(e) => setAlias(e.target.value)}
          error={aliasError ?? namingError}
          hint="Used to pick this account in projects, sessions and commands."
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          maxLength={40}
          autoFocus
          trailing={alias && !aliasError ? <span className="font-sans text-[10.5px] font-semibold text-text-3">{accountMonogram(alias)}</span> : undefined}
        />
        <div className="flex flex-col gap-2">
          <div className="text-[10px] leading-3 font-semibold tracking-[0.06em] text-text-3 uppercase" id="signin-alias-examples">Examples</div>
          <div className="flex flex-wrap gap-2" role="group" aria-labelledby="signin-alias-examples">
            {ALIAS_EXAMPLES.map((ex) => {
              const used = taken.includes(ex);
              return (
                <button
                  key={ex}
                  type="button"
                  disabled={used}
                  aria-pressed={alias === ex}
                  title={used ? `${ex} is already used` : `Use ${ex}`}
                  onClick={() => setAlias(ex)}
                  className={cn(
                    'rounded-full px-2.5 py-1 font-mono text-[11px] leading-4 font-medium transition-colors duration-150',
                    alias === ex ? 'bg-primary-soft text-primary-text' : 'bg-surface-3 text-text-2 hover:bg-surface-hover hover:text-text light:bg-surface-2 light:hover:bg-surface-3',
                    'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-text-4',
                  )}
                >
                  {ex}
                </button>
              );
            })}
          </div>
        </div>

        {showShellAlias && (
          <div className="flex flex-col gap-2 border-t border-border-soft pt-4" data-testid="shell-alias">
            {preview?.alreadyPresent ? (
              <p className="flex items-center gap-2 text-[12.5px] text-text-2">
                <Check size={13} strokeWidth={2.5} aria-hidden className="text-success" />
                <span><code className="font-mono text-[12px] text-text">{preview.aliasName}</code> is already defined in {file}</span>
              </p>
            ) : (
              <Checkbox
                checked={installAlias}
                onCheckedChange={setInstallAlias}
                disabled={!preview || !!aliasError}
                label={<>Add <code className="font-mono text-[12px]">{alias || 'the'}</code> alias to {file}</>}
                description="Run this account from any terminal. MuxCode appends one marked line."
              />
            )}
            {preview && !preview.alreadyPresent && preview.aliasName === alias && !aliasError && (
              <pre
                className={cn(
                  'selectable overflow-x-auto rounded-control border border-border bg-inset px-2.5 py-2 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap [overflow-wrap:anywhere] transition-opacity duration-150',
                  installAlias ? 'text-text-2' : 'text-text-3 opacity-80',
                )}
                aria-label="Line added to your shell file"
              >
                {preview.line}
              </pre>
            )}
          </div>
        )}
      </div>
      <Actions align="between">
        <span className="min-w-0 text-[12px] text-text-3">You can rename it later in Accounts.</span>
        <span className="flex shrink-0 items-center gap-2.5">
          <Button
            variant="ghost"
            size="lg"
            disabled={saving}
            onClick={onSkip}
            title={account ? `Keep ${account.alias}` : undefined}
          >
            Skip
          </Button>
          <Button type="submit" variant="primary" size="lg" loading={saving} disabled={!alias || !!aliasError}>
            Add account
          </Button>
        </span>
      </Actions>
    </form>
  );
}

// ---- success / error -------------------------------------------------------------------------------------------------

function SuccessStep({ relogin, onDone }: { relogin: boolean; onDone(): void }) {
  const accountId = useSignInStore((s) => s.accountId);
  const installedAlias = useSignInStore((s) => s.installedAlias);
  const account = useAccount(accountId);
  const home = useAppStore((s) => s.appInfo?.home);
  const name = account?.alias ?? 'The account';

  return (
    <div className="flex flex-col items-center text-center" data-testid="signin-success">
      <span className="mb-4 flex size-11 items-center justify-center rounded-modal bg-success-soft text-success" aria-hidden>
        <CircleCheck size={22} strokeWidth={2} />
      </span>
      <div className="text-[19px] leading-6 font-semibold text-text" role="status">
        <span className={cn(account && 'font-mono text-[18px]')}>{name}</span> is {relogin ? 'reconnected' : 'connected'}
      </div>
      <div className="mt-1.5 max-w-full text-[13px] text-text-2 [overflow-wrap:anywhere]">
        {[account?.identity.email, account?.planLabel].filter(Boolean).join(' · ')}
      </div>
      {installedAlias && (
        <p className="mt-3 text-[12px] leading-[1.5] text-text-3">
          Added <code className="font-mono text-text-2">{installedAlias.name}</code> to {tildify(installedAlias.file, home)}. Open a new terminal to use it.
        </p>
      )}
      <Actions align="center" className="w-full">
        <Button variant="primary" size="lg" onClick={onDone} autoFocus className="min-w-[120px]">Done</Button>
      </Actions>
    </div>
  );
}

function ErrorStep({ relogin, onCancel }: { relogin: boolean; onCancel(): void }) {
  const error = useSignInStore((s) => s.error);
  const begin = useSignInStore((s) => s.begin);
  const back = () => useSignInStore.setState({ step: 'intro', error: undefined });

  return (
    <div className="flex flex-col" data-testid="signin-error">
      <div className="flex items-start gap-3.5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-card bg-error-soft text-error" aria-hidden>
          <CircleAlert size={19} strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1" role="alert">
          <div className="text-[17px] leading-6 font-semibold text-text">Sign-in didn&apos;t finish</div>
          <p className="selectable mt-1 text-[13px] leading-[1.5] break-words text-text-2">{error}</p>
          <p className="mt-2 text-[12px] leading-[1.5] text-text-3">
            {/* A relogin can fail after the CLI stored another account's sign-in (a changed accountUuid, TF 1.9), so only a new
                account can promise that nothing changed. */}
            {relogin ? '' : 'No account was added. '}Try again, or go back to check the email and SSO options.
          </p>
        </div>
      </div>
      <Actions align="between">
        <Button variant="ghost" size="lg" icon={ArrowLeft} onClick={back} className="-ml-3">Back</Button>
        <span className="flex items-center gap-2.5">
          <Button variant="secondary" size="lg" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" size="lg" icon={RotateCw} onClick={() => void begin()} autoFocus>Retry</Button>
        </span>
      </Actions>
    </div>
  );
}
