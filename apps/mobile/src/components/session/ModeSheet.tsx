// Permission mode (DESIGN §4 mode chip, docs/REMOTE.md §3.3, §3.4).
//
// Five of the six modes are free from a phone. **Bypass is the exception, and it is the whole reason this sheet explains rather
// than disables**: it needs the device's `bypass` capability *and* the Mac's own `allowBypassPermissions` opt-in, and those two
// failures have two different answers — arm a capability on the devices list, or turn a setting on in Settings. A greyed row
// with no sentence would send the owner to the wrong one.
//
// The Mac has no `settings.changed` event, so a setting the owner has just turned on at the Mac reaches the phone on the next
// cold sync. "Check again" is that sync, offered on the row itself rather than hidden behind a pull gesture.
//
// Once both Mac-side gates are open, the phone's own one closes over it: bypass is held, not tapped, behind a face
// (REMOTE.md §3.4 gate 2). That gate is `src/approvals` — the same `confirmBypass` and `HoldToConfirm` a dangerous permission
// answer passes through — because entering bypass and allowing `rm -rf` deserve exactly the same friction.
//
// A Grok session (ARCHITECTURE §2e, DESIGN §6.22) lists the six too, but only Ask and Bypass can be picked — the other four say why,
// in the Mac's words — and switching between the two restarts Grok. When Claude's settings give Grok a default mode of their own
// (LiveSessionState.inheritedPermissionMode, TF 10.12) the sheet says so under the list.

import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ALL_MODES, MODE_META, inheritedModeSentence, modeDescriptionFor } from '@shared/permissionModes';
import type { InheritedPermissionMode, PermissionMode } from '@shared/models';
import { PROVIDER_CAPS, effectiveModeFor, type AgentProvider } from '@shared/providers';

import { BYPASS_HOLD_LABEL, BYPASS_NOTE, HoldToConfirm, confirmBypass } from '../../approvals';
import { gate } from '../../auth';
import { Text } from '../Text';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import type { ControlContext, MacSettings } from '../../session/controls';
import { capNote, permissionModeControl } from '../../session/controls';

export interface ModeSheetProps {
  open: boolean;
  onClose(): void;
  current: PermissionMode;
  /** True while a mode change is queued for the next idle boundary (`LiveSessionState.permissionModePending`). */
  pending?: boolean;
  access: ControlContext;
  settings: MacSettings;
  onPick(mode: PermissionMode): Promise<void>;
  /** Re-runs the cold sync, for a Mac setting the owner has just changed. */
  onRefresh(): void;
  onNotice(message: string): void;
  /** The agent the session runs on (sessionProvider). Default Claude. */
  provider?: AgentProvider;
  /** `LiveSessionState.inheritedPermissionMode`: the mode Grok also follows from Claude's settings. */
  inherited?: InheritedPermissionMode;
}

/** A risk word beside the row, so "Auto" and "Bypass" do not read like two equally ordinary choices. */
const RISK_BADGE: Readonly<Record<'low' | 'medium' | 'high', string | undefined>> = {
  low: undefined,
  medium: undefined,
  high: 'Risky',
};

export function ModeSheet({ open, onClose, current: stored, pending, access, settings, onPick, onRefresh, onNotice, provider = 'claude', inherited }: ModeSheetProps) {
  // A stored mode the provider lacks runs as Ask (effectiveModeFor): that is the row checked.
  const current = effectiveModeFor(provider, stored);
  const bypass = permissionModeControl('bypassPermissions', access, settings, provider);
  /** The bypass row was tapped: the hold appears under the list rather than the tap doing it. */
  const [arming, setArming] = useState(false);
  const [holding, setHolding] = useState(false);

  useEffect(() => {
    if (!open) setArming(false);
  }, [open]);

  const enterBypass = () => {
    setHolding(true);
    void confirmBypass(gate)
      .then(async (verdict) => {
        if (!verdict.ok) {
          onNotice(`${verdict.problem.title}. ${verdict.problem.detail}`);
          return;
        }
        // A phone with nothing enrolled still gets in — the boundary is the Mac's capability, not this prompt — but it is told
        // that it could not ask, rather than the check failing silently (src/auth/gate.ts).
        if (verdict.note) onNotice(verdict.note);
        await onPick('bypassPermissions');
        setArming(false);
        onClose();
      })
      .catch((e: unknown) => onNotice(e instanceof Error ? e.message : 'The mode did not change.'))
      .finally(() => setHolding(false));
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Permission mode"
      subtitle={
        pending
          ? 'A change is already queued; it takes effect when the current turn ends.'
          : `What ${PROVIDER_CAPS[provider].name} may do before it asks you.`
      }
    >
      {ALL_MODES.map((mode) => {
        const meta = MODE_META[mode];
        const state = permissionModeControl(mode, access, settings, provider);
        const badge = RISK_BADGE[meta.risk];
        return (
          <OptionRow
            key={mode}
            title={meta.title}
            description={modeDescriptionFor(mode, provider)}
            selected={mode === current}
            {...(badge ? { badge } : {})}
            {...(state.enabled ? {} : { unavailable: state.reason ?? 'Not available from this phone.' })}
            onPress={() => {
              if (mode === 'bypassPermissions') {
                setArming(true);
                return;
              }
              onClose();
              onPick(mode).catch((e: unknown) => onNotice(e instanceof Error ? e.message : 'The mode did not change.'));
            }}
          />
        );
      })}

      {inherited ? (
        <Text variant="secondary" tone="warningText">
          {inheritedModeSentence(inherited)}
        </Text>
      ) : null}

      {/* Bypass's own explanation, once, under the list. "Check again" is the cold sync: the IPC contract has no
          `settings.changed` event, so a gate the owner has just opened at the Mac is learnt by asking again. */}
      {!bypass.enabled && bypass.reason ? (
        <CapabilityNote reason={bypass.reason} action={{ label: 'Check again', onPress: onRefresh }} />
      ) : null}

      {bypass.enabled && arming && current !== 'bypassPermissions' ? (
        <View style={styles.arm}>
          <Text variant="secondary" tone="warningText">
            {BYPASS_NOTE}
          </Text>
          {/* The capability lapses eight hours after it was armed (§3.4). Saying when is the difference between a control that
              stops working and one that told the owner it would. */}
          {capNote('bypass', access) ? <Text variant="meta">{capNote('bypass', access)}</Text> : null}
          <HoldToConfirm label={BYPASS_HOLD_LABEL} busy={holding} onConfirm={enterBypass} />
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  arm: { gap: 10, paddingTop: 6 },
});
