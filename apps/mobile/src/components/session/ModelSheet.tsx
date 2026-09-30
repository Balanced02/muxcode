// The model picker (DESIGN §4 model chip, ARCHITECTURE §5.8).
//
// `conversations.listModels` asks the running process what it actually offers and falls back to the account's probed list, so
// the phone never has to know which models an account has — it asks the same question the desktop's picker asks.

import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';

import type { MuxHandlers } from '@protocol/channels';
import type { AccountModel } from '@shared/models';

import { Text } from '../Text';
import { CapabilityNote, OptionRow } from '../sheets/OptionRow';
import { Sheet } from '../sheets/Sheet';
import { modelSheetPick, modelSheetRows, type ControlState } from '../../session/controls';

export interface ModelSheetProps {
  open: boolean;
  onClose(): void;
  conversationId: string;
  api: MuxHandlers | null;
  /**
   * `Conversation.model`: the model the session was set to, if any. The checked row follows it (none chosen: the plan default), as the
   * Mac's picker does — never the running system/init id, which is a resolved id (`claude-sonnet-5-5`) no row's value equals.
   */
  chosen?: string;
  control: ControlState;
  onPick(model: string): Promise<void>;
  onNotice(message: string): void;
}

export function ModelSheet({ open, onClose, conversationId, api, chosen, control, onPick, onNotice }: ModelSheetProps) {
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
        modelSheetRows(models, chosen).map((m) => (
          <OptionRow
            key={m.value}
            title={m.title}
            {...(m.description ? { description: m.description } : {})}
            // The resolved id is worth showing: "Sonnet" runs claude-sonnet-5-5 on CLI 2.1.284, and neither the display name nor the
            // value says which version, or which context window, a row is on.
            {...(m.meta ? { meta: m.meta } : {})}
            selected={m.selected}
            {...(control.enabled ? {} : { unavailable: control.reason ?? 'Not available from this phone.' })}
            onPress={() => {
              onClose();
              const model = modelSheetPick(m);
              if (model === null) return;
              onPick(model).catch((e: unknown) => onNotice(e instanceof Error ? e.message : 'The model did not change.'));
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
