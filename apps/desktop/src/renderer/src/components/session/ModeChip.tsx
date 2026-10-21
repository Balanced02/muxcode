// Composer permission-mode chip (DESIGN §4 composer footer; PERMISSION_SPEC §D1/§D2). A small pill left of the account label:
// the current mode's icon + label, tinted by risk (Bypass error + shield-off, Plan purple, acceptEdits/auto/dontAsk warning).
// Clicking opens a menu of all six modes with descriptions; unavailable ones are disabled and say why. ⇧Tab in the composer
// cycles modes (Composer forwards the keystroke through the imperative `cycle()` handle) exactly like Claude Code, with a small
// toast of the new mode. The first switch into Bypass in a session asks for confirmation ("Don't ask again" persists
// AppSettings.bypassConfirmed) before the mode change / respawn proceeds.
//
// On a Grok session (ARCHITECTURE §2e, DESIGN §6.22) the menu still lists all six, but only Ask and Bypass are offered — ACP opens a
// session with `_meta.yoloMode` and nothing else that sets a mode (TF 10.7) — the other four disabled with their reason, and ⇧Tab cycles
// Ask ↔ Bypass. A stored mode Grok does not have shows as the Ask it runs as (effectiveModeFor). When Claude's settings give Grok a
// default mode of their own (LiveSessionState.inheritedPermissionMode, TF 10.12) the menu says so under the list.

import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, ClipboardList, Clock, Pencil, Shield, ShieldOff, ShieldX, TriangleAlert, Zap, type LucideProps } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentType } from 'react';
import type { PermissionMode } from '@shared/models';
import {
  ALL_MODES, MODE_META, availableCycleModes, inheritedModeSentence, modeDescriptionFor, modeLabel, nextMode, type ModeAvailability,
} from '@shared/permissionModes';
import { PROVIDER_CAPS, effectiveModeFor, permissionModeUnavailableReason, type AgentProvider } from '@shared/providers';
import { cn } from '../../lib/cn';
import { useAppStore } from '../../state/appStore';
import { useSessionStore } from '../../state/sessionStore';
import { useUiStore } from '../../state/uiStore';
import { Checkbox } from '../ui/Controls';
import { ConfirmDialog } from '../home/ConfirmDialog';

/** Imperative surface the Composer drives on ⇧Tab. */
export interface ModeChipHandle {
  cycle(): void;
}

export interface ModeChipProps {
  conversationId: string;
  /** The agent the session runs on (lib/provider): Grok offers Ask and Bypass only. Default Claude. */
  provider?: AgentProvider;
}

const MODE_ICON: Record<PermissionMode, ComponentType<LucideProps>> = {
  default: Shield,
  acceptEdits: Pencil,
  plan: ClipboardList,
  auto: Zap,
  bypassPermissions: ShieldOff,
  dontAsk: ShieldX,
};

/** Chip tint by mode (DESIGN §4): plan purple, bypass error, the auto-acting modes warning, Ask neutral. */
function chipTone(mode: PermissionMode): string {
  if (mode === 'bypassPermissions') return 'border-error/40 bg-error-soft text-error-text hover:brightness-105 data-[state=open]:brightness-105';
  if (mode === 'plan') return 'border-purple/30 bg-purple/10 text-purple-text hover:bg-purple/[0.15] data-[state=open]:bg-purple/[0.15]';
  if (mode === 'acceptEdits' || mode === 'auto' || mode === 'dontAsk') return 'border-warning/30 bg-warning-soft text-warning-text hover:brightness-105 data-[state=open]:brightness-105';
  return 'border-border bg-surface-2 text-text-2 hover:bg-surface-3 hover:text-text data-[state=open]:bg-surface-3';
}
const ICON_TONE: Partial<Record<PermissionMode, string>> = {
  bypassPermissions: 'text-error',
  plan: 'text-purple',
  acceptEdits: 'text-warning',
  auto: 'text-warning',
  dontAsk: 'text-warning',
};
const RISK_DOT: Record<'low' | 'medium' | 'high', string> = { low: 'bg-success', medium: 'bg-warning', high: 'bg-error' };

/** Why a mode is not selectable right now (null = available): the provider's reason first (a Grok session has no Plan), then the opt-in. */
function unavailableReason(mode: PermissionMode, a: ModeAvailability): string | null {
  const provider = permissionModeUnavailableReason(mode, a.provider ?? 'claude');
  if (provider) return provider;
  if (mode === 'bypassPermissions' && !a.allowBypass) return 'Enable in Settings › Permissions';
  if (mode === 'auto' && a.autoAvailable === false) return 'Not available on this plan or model';
  return null;
}

export const ModeChip = forwardRef<ModeChipHandle, ModeChipProps>(function ModeChip({ conversationId, provider = 'claude' }, ref) {
  const live = useSessionStore((s) => s.sessions[conversationId]?.live);
  const conversation = useSessionStore((s) => s.sessions[conversationId]?.conversation);
  const setPermissionMode = useSessionStore((s) => s.setPermissionMode);
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const pushNotice = useAppStore((s) => s.pushNotice);

  // The mode the session runs: a stored mode its provider lacks runs as Ask (effectiveModeFor) and stays stored for a later Claude segment.
  const mode: PermissionMode = effectiveModeFor(provider, live?.permissionMode ?? conversation?.permissionMode ?? 'default');
  const inherited = provider === 'grok' ? live?.inheritedPermissionMode : undefined;
  const agent = PROVIDER_CAPS[provider].name;
  // B3: a permission-mode change (a bypass respawn, or a bypass-off drop) is queued for the next idle boundary and has NOT taken effect yet.
  const pending = !!live?.permissionModePending;
  const allowBypass = !!settings?.allowBypassPermissions;
  const bypassConfirmed = !!settings?.bypassConfirmed;
  const availability = useMemo<ModeAvailability>(() => ({ allowBypass, provider }), [allowBypass, provider]);

  const [menuOpen, setMenuOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<{ mode: PermissionMode; toast: boolean } | null>(null);
  const [dontAsk, setDontAsk] = useState(false);

  const applyMode = useCallback(
    (next: PermissionMode, toast: boolean) => {
      if (next === mode) return;
      void setPermissionMode(conversationId, next);
      if (toast) pushNotice({ level: 'info', message: `Permission mode: ${modeLabel(next)}`, timeoutMs: 1500 });
    },
    [mode, conversationId, setPermissionMode, pushNotice],
  );

  const requestMode = useCallback(
    (next: PermissionMode, toast: boolean) => {
      if (next === mode) return;
      // The palette can ask for any mode; a mode the provider lacks is refused here as main would refuse it.
      const unsupported = permissionModeUnavailableReason(next, provider);
      if (unsupported) {
        pushNotice({ level: 'warn', message: unsupported, timeoutMs: 6000 });
        return;
      }
      if (next === 'bypassPermissions') {
        if (!allowBypass) {
          pushNotice({ level: 'warn', message: 'Turn on “Allow bypass permissions mode” in Settings › Permissions first', timeoutMs: 6000 });
          return;
        }
        if (!bypassConfirmed) {
          setDontAsk(false);
          setPendingConfirm({ mode: next, toast });
          return;
        }
      }
      applyMode(next, toast);
    },
    [mode, provider, allowBypass, bypassConfirmed, applyMode, pushNotice],
  );

  const cycle = useCallback(() => {
    requestMode(nextMode(mode, availability), true);
  }, [mode, availability, requestMode]);
  useImperativeHandle(ref, () => ({ cycle }), [cycle]);

  // The palette's bypass commands funnel through the SAME first-switch confirmation as ⇧Tab (uiStore.requestBypassConfirm), so bypass
  // is never entered from the palette without the "Switch to Bypass?" dialog.
  const bypassConfirmRequest = useUiStore((s) => s.bypassConfirmRequest);
  const handledBypass = useRef(bypassConfirmRequest?.seq ?? 0);
  useEffect(() => {
    if (!bypassConfirmRequest || bypassConfirmRequest.seq === handledBypass.current) return;
    handledBypass.current = bypassConfirmRequest.seq;
    if (bypassConfirmRequest.conversationId === conversationId) requestMode('bypassPermissions', true);
  }, [bypassConfirmRequest, conversationId, requestMode]);

  const confirmBypass = useCallback(async () => {
    const p = pendingConfirm;
    if (!p) return;
    if (dontAsk) await updateSettings({ bypassConfirmed: true });
    applyMode(p.mode, p.toast);
  }, [pendingConfirm, dontAsk, updateSettings, applyMode]);

  const Icon = MODE_ICON[mode];

  return (
    <>
      <RadixMenu.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <RadixMenu.Trigger asChild>
          <button
            type="button"
            aria-label={`Permission mode: ${modeLabel(mode)}`}
            title={pending ? 'Starts when the current task or background work finishes.' : 'Permission mode (⇧⇥ to cycle)'}
            data-testid="mode-chip"
            data-mode={mode}
            data-pending={pending || undefined}
            className={cn(
              'inline-flex h-[22px] max-w-[150px] shrink-0 items-center gap-1 rounded-chip border pr-1 pl-1.5 text-[10.5px] font-semibold transition-colors duration-150 outline-none focus-visible:ring-1 focus-visible:ring-primary',
              chipTone(mode),
            )}
          >
            <Icon size={11} strokeWidth={2.2} aria-hidden className={cn('shrink-0', ICON_TONE[mode])} />
            <span className="truncate">{modeLabel(mode)}</span>
            {pending && <Clock size={10} strokeWidth={2.4} aria-hidden className="shrink-0 animate-pulse opacity-80" data-testid="mode-chip-pending" />}
            <ChevronDown size={10} aria-hidden className="shrink-0 opacity-60" />
          </button>
        </RadixMenu.Trigger>
        <RadixMenu.Portal>
          <RadixMenu.Content
            side="top"
            align="end"
            sideOffset={6}
            collisionPadding={8}
            className={cn(
              'no-drag z-[90] w-[288px] overflow-hidden rounded-card border border-border-strong bg-elevated p-1 text-text shadow-popover outline-none',
              'data-[state=open]:animate-pop-in data-[state=closed]:animate-pop-out',
            )}
            data-testid="mode-menu"
          >
            <div className="type-section px-2.5 pt-2 pb-1">Permission mode</div>
            <RadixMenu.RadioGroup value={mode} onValueChange={(m) => requestMode(m as PermissionMode, false)}>
              {ALL_MODES.map((m) => {
                const meta = MODE_META[m];
                const ItemIcon = MODE_ICON[m];
                const reason = unavailableReason(m, availability);
                const disabled = !!reason;
                const checked = m === mode;
                return (
                  <RadixMenu.RadioItem
                    key={m}
                    value={m}
                    disabled={disabled}
                    data-testid={`mode-option-${m}`}
                    className={cn(
                      'group flex cursor-default items-start gap-2.5 rounded-[7px] px-2.5 py-1.5 outline-none select-none',
                      'data-[highlighted]:bg-surface-hover data-[disabled]:opacity-45',
                    )}
                  >
                    <ItemIcon size={14} strokeWidth={2} aria-hidden className={cn('mt-[3px] shrink-0', checked ? 'text-text' : 'text-text-3')} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-text">
                        <span className="truncate">{meta.title}</span>
                        <span aria-hidden title={`${meta.risk} risk`} className={cn('size-1.5 shrink-0 rounded-full', RISK_DOT[meta.risk])} />
                      </span>
                      <span className="text-[11px] leading-snug text-text-3">{reason ?? modeDescriptionFor(m, provider)}</span>
                    </span>
                    <RadixMenu.ItemIndicator className="mt-[3px] shrink-0">
                      <Check size={13} strokeWidth={2.5} aria-hidden className="text-primary" />
                    </RadixMenu.ItemIndicator>
                  </RadixMenu.RadioItem>
                );
              })}
            </RadixMenu.RadioGroup>
            {inherited && (
              <div className="mt-1 flex items-start gap-1.5 border-t border-border px-2.5 pt-1.5 pb-0.5 text-[11px] leading-snug text-warning-text" data-testid="mode-menu-inherited">
                <TriangleAlert size={12} aria-hidden className="mt-px shrink-0 text-warning" />
                <span>{inheritedModeSentence(inherited)}</span>
              </div>
            )}
            <div className="mt-1 border-t border-border px-2.5 pt-1.5 pb-1 text-[10.5px] text-text-4">
              ⇧⇥ cycles {availableCycleModes(availability).map(modeLabel).join(' → ')}
            </div>
          </RadixMenu.Content>
        </RadixMenu.Portal>
      </RadixMenu.Root>

      <ConfirmDialog
        open={!!pendingConfirm}
        onOpenChange={(o) => !o && setPendingConfirm(null)}
        title="Switch to Bypass permissions?"
        confirmLabel="Switch to Bypass"
        tone="danger"
        onConfirm={confirmBypass}
      >
        <div className="flex flex-col gap-3">
          <p>
            {agent} will run tools and edit files without asking. Only use Bypass in a sandbox or a worktree you can throw away.
          </p>
          <Checkbox
            checked={dontAsk}
            onCheckedChange={setDontAsk}
            label="Don't ask again"
            aria-label="Don't ask again"
          />
        </div>
      </ConfirmDialog>
    </>
  );
});
