// The model picker (DESIGN §4 model chip, ARCHITECTURE §5.8).
//
// `conversations.listModels` asks the running process what it actually offers and falls back to the account's probed list, so
// the phone never has to know which models an account has — it asks the same question the desktop's picker asks.

import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';

import type { MuxHandlers } from '@protocol/channels';
import { DEFAULT_MODEL_VALUE } from '@shared/effort';
import type { AccountModel } from '@shared/models';

import { Text } from '../Text';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import type { ControlState } from '../../session/controls';

export interface ModelSheetProps {
  open: boolean;
  onClose(): void;
  conversationId: string;
  api: MuxHandlers | null;
  /** `LiveSessionState.model ?? Conversation.model`: what the session runs on now. */
  current?: string;
  control: ControlState;
  onPick(model: string): Promise<void>;
  onNotice(message: string): void;
}

export function ModelSheet({ open, onClose, conversationId, api, current, control, onPick, onNotice }: ModelSheetProps) {
  const [models, setModels] = useState<AccountModel[] | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!open || !api) return;
    let live = true;
    setError(undefined);
    api.conversations.listModels(conversationId).then(
      (list) => {
        if (live) setModels(list);
      },
      (e: unknown) => {
        if (live) setError(e instanceof Error && e.message ? e.message : 'Your Mac did not answer.');
      },
    );
    return () => {
      live = false;
    };
  }, [open, api, conversationId]);

  return (
    <Sheet open={open} onClose={onClose} title="Model" subtitle="Applies to this session from its next turn.">
      {!control.enabled && control.reason ? <CapabilityNote reason={control.reason} /> : null}
      {models === null ? (
        <Text variant="secondary">{error ?? 'Asking your Mac which models this account has…'}</Text>
      ) : models.length === 0 ? (
        <Text variant="secondary">
          This account has not reported a model list yet. Open the session on your Mac once, and it will.
        </Text>
      ) : (
        models.map((m) => (
          <OptionRow
            key={m.value}
            title={m.displayName ?? m.value}
            {...(m.description ? { description: m.description } : {})}
            // The resolved id is worth showing: `claude-opus-5[1m]` and `claude-opus-5` are the same family and a different
            // context window, and the display name does not always say which one a session is on.
            {...(m.value !== DEFAULT_MODEL_VALUE ? { meta: m.value } : {})}
            selected={m.value === current}
            {...(control.enabled ? {} : { unavailable: control.reason ?? 'Not available from this phone.' })}
            onPress={() => {
              onClose();
              onPick(m.value).catch((e: unknown) => onNotice(e instanceof Error ? e.message : 'The model did not change.'));
            }}
          />
        ))
      )}
      {error && models !== null ? (
        <Text variant="meta" tone="errorText" style={styles.error}>
          {error}
        </Text>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  error: { paddingTop: 4 },
});
