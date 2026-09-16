// First launch (DESIGN §6.5; ARCHITECTURE §6 route #/onboarding): discovery (A AmE5L) → import detected accounts (B eXacd) →
// connect more accounts (B ry65w, sign-in + Name this account in SignInDialog). Finish → setup.completeOnboarding → #/home.
// Step state lives in state/setupStore.ts, so leaving the route (e.g. the gallery) and coming back keeps the flow; it is also mirrored
// into sessionStorage, so a renderer reload resumes at the same step. A sign-in whose Name this account step a reload, crash or
// restart dropped (Account.needsNaming) reopens that step here, once per account.

import { useEffect, useLayoutEffect, useRef } from 'react';
import { useAccountsStore } from '../../state/accountsStore';
import { ONBOARDING_STEPS, pendingNamingAccount, useSetupStore } from '../../state/setupStore';
import { useUiStore } from '../../state/uiStore';
import { TitleBarCenter } from '../layout/TitleBarSlot';
import { ConnectStep } from './ConnectStep';
import { DiscoveryStep } from './DiscoveryStep';
import { ImportStep } from './ImportStep';
import { StepDots } from './parts';

const STEP_LABELS = ['Check this Mac', 'Import accounts', 'Connect accounts'] as const;

export function OnboardingView() {
  const step = useSetupStore((s) => s.step);
  const scrollRef = useRef<HTMLDivElement>(null);
  const index = ONBOARDING_STEPS.indexOf(step);

  // Coming back after finishing (e.g. to run setup again) starts a fresh flow and scan, before the old step paints.
  useLayoutEffect(() => {
    if (useSetupStore.getState().completed) useSetupStore.getState().reset();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: 0 });
  }, [step]);

  // Resume Name this account for an account connected before the reload (never over another open sign-in dialog).
  const unnamedId = useAccountsStore((s) => pendingNamingAccount(s.accounts));
  const signInOpen = useUiStore((s) => !!s.signIn);
  useEffect(() => {
    if (unnamedId && !signInOpen) useUiStore.getState().openSignIn({ namingAccountId: unnamedId });
  }, [unnamedId, signInOpen]);

  return (
    <>
      <TitleBarCenter>
        <StepDots current={index} total={ONBOARDING_STEPS.length} labels={STEP_LABELS} />
      </TitleBarCenter>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="onboarding">
        <div className="flex min-h-full flex-col items-center justify-center px-6 pt-8 pb-14">
          {step === 'discover' && <DiscoveryStep key="discover" />}
          {step === 'import' && <ImportStep key="import" />}
          {step === 'connect' && <ConnectStep key="connect" />}
        </div>
      </div>
    </>
  );
}
