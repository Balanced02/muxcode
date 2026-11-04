// The choice "Add account" opens wherever an account can be added (DESIGN §6.7, §6.6, §6.2): a Claude account (sign in on claude.ai), a
// Grok account (a device code at xAI; MuxCode runs grok login) and, for an owner who set up MuxCode before Grok or signed in to grok in a
// terminal, Import an existing Grok home… (Re-run setup's scan, which offers ~/.grok and an exported GROK_HOME). The Grok items need a
// grok resolved (AppInfo.grokBinary, ARCHITECTURE §5.3b): without one the caller signs in to Claude directly (`grokAccountsOffered`).

import { FolderInput, KeyRound, UserPlus } from 'lucide-react';
import type { BinaryInfo } from '@shared/models';
import { useAppStore } from '../../state/appStore';
import { useUiStore } from '../../state/uiStore';
import { DropdownMenuItem } from '../ui/DropdownMenu';

/** Whether "Add account" is a choice (a grok was resolved, found or not) rather than Claude's sign-in alone. */
export function useGrokAccountsOffered(): BinaryInfo | undefined {
  return useAppStore((s) => s.appInfo?.grokBinary);
}

/** The menu's items; the Grok ones are disabled, with why, when no grok was found. Copilot and Codex are offered only when their CLI path is set. */
export function AddAccountMenuItems({ grokBinary }: { grokBinary?: BinaryInfo }) {
  const openSignIn = useUiStore((s) => s.openSignIn);
  const navigate = useUiStore((s) => s.navigate);
  const copilotReady = useAppStore((s) => !!s.appInfo?.copilotBinary?.path);
  const codexReady = useAppStore((s) => !!s.appInfo?.codexBinary?.path);
  const noGrok = grokBinary ? (grokBinary.path ? undefined : grokBinary.warning ?? 'No grok was found on this Mac') : undefined;
  return (
    <>
      <DropdownMenuItem icon={UserPlus} description="Sign in on claude.ai in your browser" onSelect={() => openSignIn()}>
        Claude account
      </DropdownMenuItem>
      {grokBinary && (
        <DropdownMenuItem
          icon={KeyRound}
          disabled={!!noGrok}
          description={noGrok ?? 'Confirm a device code at xAI; MuxCode runs grok login'}
          onSelect={() => openSignIn({ provider: 'grok' })}
        >
          Grok account
        </DropdownMenuItem>
      )}
      {grokBinary && !noGrok && (
        <DropdownMenuItem icon={FolderInput} description="Check this Mac for a Grok home grok already signed in to" onSelect={() => navigate({ name: 'onboarding' })}>
          Import an existing Grok home…
        </DropdownMenuItem>
      )}
      {copilotReady && (
        <DropdownMenuItem
          icon={KeyRound}
          description="Confirm a device code on GitHub; MuxCode runs copilot login"
          onSelect={() => openSignIn({ provider: 'copilot' })}
        >
          Add Copilot account
        </DropdownMenuItem>
      )}
      {codexReady && (
        <DropdownMenuItem
          icon={KeyRound}
          description="Sign in with ChatGPT in your browser, or with a device code"
          onSelect={() => openSignIn({ provider: 'codex' })}
        >
          Add Codex account
        </DropdownMenuItem>
      )}
    </>
  );
}
