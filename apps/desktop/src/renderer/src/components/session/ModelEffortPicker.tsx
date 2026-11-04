// Session header Model & effort picker (DESIGN §5 header right, §6.1): the pill reads "Opus (1M context) · High" (just the model name when
// the model has no effort setting or nothing is chosen yet), and "… · High · Ultracode" while ultracode is on (the level stays). The
// popover lists the session account's CLI models (with descriptions), an Effort control with the choices that model accepts (others
// disabled, with a tooltip): Default and the levels, and under it the Ultracode switch, which runs at whatever level is picked. When the
// running CLI applies another level than the one sent (an organisation cap), it says "Applied: High (capped)".
//
// A Grok, Copilot or Codex session (ARCHITECTURE §2e) reads and sets its own pair, `agentSettings.grok`, `.copilot` or `.codex`
// (sessionModelSettings), so the Claude model survives the trip. Its list is the session's (conversations.listModels), fetched when the
// popover opens; with nothing chosen it runs the home's default (`isDefault`). Its effort control has no Ultracode switch. Grok has no
// "Use a specific model…" row: it takes only the models it lists (TF 10.5). Copilot keeps that row, because an empty catalog accepts a
// launch-flag model id. Codex keeps it too, the id going on the next `turn/start` as given. Its model and effort apply from that turn, with
// no restart (TF 13.8), and its `ultra` is no EffortLevel, so the levels read from the model list never offer it.

import { Check, ChevronDown, Plus, RotateCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Account, AccountModel, Conversation, LiveSessionState } from '@shared/models';
import { homeDefaultModel } from '@shared/modelNames';
import { runsOnDriver, PROVIDER_CAPS, sessionModelSettings, type AgentProvider } from '@shared/providers';
import { api } from '../../lib/api';
import { ULTRACODE_DESCRIPTION, ULTRACODE_LABEL, effortChoiceDescription, effortLabel } from '@shared/effort';
import { cn } from '../../lib/cn';
import { effortView, ultracodeView } from '../../lib/effort';
import { findModelOption, modelLabel, modelOptionName, selectedModelValue } from '../../lib/models';
import { useAccountsStore } from '../../state/accountsStore';
import { useSessionStore } from '../../state/sessionStore';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';
import { EffortControl } from './EffortControl';
import { UltracodeSwitch } from './UltracodeSwitch';

export interface ModelEffortPickerProps {
  conversationId: string;
  conversation?: Conversation;
  live?: LiveSessionState;
  account?: Account;
  /** The agent the session runs on (SessionView's currentProviderOf). Default Claude. */
  provider?: AgentProvider;
}

export function ModelEffortPicker({ conversationId, conversation, live, account, provider = 'claude' }: ModelEffortPickerProps) {
  const grok = provider === 'grok';
  const ownModel = runsOnDriver(provider);
  const exampleModel = provider === 'codex' ? 'gpt-5-codex' : 'claude-opus-4-8';
  const setModel = useSessionStore((s) => s.setModel);
  const setEffort = useSessionStore((s) => s.setEffort);
  const setUltracode = useSessionStore((s) => s.setUltracode);
  // "Use a specific model…": run a model id the CLI accepts but the catalog doesn't advertise (passed to --model verbatim by setModel).
  const [specificOpen, setSpecificOpen] = useState(false);
  const [specificId, setSpecificId] = useState('');
  const submitSpecific = () => {
    const id = specificId.trim();
    if (!id) return;
    void setModel(conversationId, id);
    setSpecificId('');
    setSpecificOpen(false);
  };
  const refreshAccount = useAccountsStore((s) => s.refresh);
  const refreshing = useAccountsStore((s) => (account ? !!s.refreshing[account.id] : false));
  // Grok: the session's own list, asked for each time the popover opens (the account's probed list until it answers).
  const [open, setOpen] = useState(false);
  const [sessionModels, setSessionModels] = useState<{ conversationId: string; list: AccountModel[] }>();
  useEffect(() => {
    if (!ownModel || !open) return;
    let current = true;
    api.conversations.listModels(conversationId).then(
      (list) => {
        if (current && list.length > 0) setSessionModels({ conversationId, list });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [ownModel, open, conversationId]);
  // Models come only from the session account's CLI initialize response; the running model from system/init (live.model).
  const accountModels = (ownModel && sessionModels?.conversationId === conversationId ? sessionModels.list : undefined) ?? account?.models;
  const models = accountModels ?? [];
  const settings = sessionModelSettings(conversation, provider);
  const chosen = settings.model;
  const running = live?.model;
  const name = modelLabel(chosen, running, models);
  const selected = selectedModelValue(chosen, models);
  // The model the levels are read for: a Grok session with nothing chosen runs its home's default model, not a `default` row.
  const effortModel = chosen ?? running ?? (ownModel ? homeDefaultModel(models) : undefined);
  const effort = effortView({ models: accountModels, model: effortModel, requested: settings.effort, live });
  const ultra = ownModel
    ? { supported: false, requested: false, on: false }
    : ultracodeView({ models: accountModels, model: chosen ?? running, requested: conversation?.ultracode, live });
  // Ultracode only counts on a model that can run it: a stored preference on an xhigh-incapable model shows off (the switch is disabled
  // with its reason) and the pill drops it. It never replaces the level.
  const ultraActive = ultra.on && ultra.supported;
  const effortPillLabel = effort.label;
  const text = [name, effortPillLabel, ultraActive ? ULTRACODE_LABEL : undefined].filter(Boolean).join(' · ');
  // A chosen model is named like the pill (its exact entry, else the id as typed); with none chosen, the running model's family entry.
  const modelName = chosen ? name : modelOptionName(findModelOption(models, running) ?? findModelOption(models, 'default') ?? { value: name, displayName: name });

  const note = effort.supported.length === 0
      ? { tone: 'muted' as const, text: `${modelName} has no effort setting.` }
      : effort.capped
        ? {
            tone: 'warning' as const, text: `Applied: ${effort.applied ? effortLabel(effort.applied) : 'none'} (capped)`,
            title: ownModel
              ? `${PROVIDER_CAPS[provider].name} runs a lower level than the one MuxCode set for this model.`
              : "Claude Code runs a lower level: the organisation's effort limit for this model.",
          }
        : effort.loweredForModel && effort.requested && effort.effective
          ? { tone: 'warning' as const, text: `${effortLabel(effort.requested)} isn't available for ${modelName}; ${effortLabel(effort.effective)} is used.` }
          : effort.effective
            ? { tone: 'muted' as const, text: effortChoiceDescription(effort.effective) }
            : { tone: 'muted' as const, text: effort.applied ? `The model's default (${effortLabel(effort.applied)}).` : "The model's default effort." };

  return (
    <Popover onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Model: ${text}`}
          title={running && running !== chosen ? `Running ${running}` : 'Model and effort'}
          data-testid="session-model"
          className="inline-flex h-7 max-w-[300px] min-w-0 shrink-0 items-center gap-1.5 rounded-control border border-border px-[9px] text-[12px] font-medium text-[color-mix(in_srgb,var(--mux-text-2)_75%,var(--mux-text))] transition-colors duration-150 hover:bg-surface-2 hover:text-text data-[state=open]:bg-surface-2"
        >
          <span className="min-w-0 truncate">
            {name}
            {effortPillLabel && <span className="text-text-3">{` · ${effortPillLabel}`}</span>}
            {ultraActive && (
              <span className="text-text-3">
                {' · '}
                <span data-testid="session-model-ultracode" className="sheen-text">{ULTRACODE_LABEL}</span>
              </span>
            )}
          </span>
          <ChevronDown size={12} aria-hidden className="shrink-0 text-text-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" width="auto" className="w-[340px]" aria-label="Model and effort" data-testid="model-effort-popover">
        <div className="flex flex-col p-1">
          <div className="type-section px-2.5 pt-2 pb-1">{account ? `Models on ${account.alias}` : 'Model'}</div>
          {models.length > 0 ? (
            <div role="radiogroup" aria-label="Model" className="flex max-h-[280px] flex-col overflow-y-auto">
              {models.map((m) => {
                const checked = m.value === selected;
                return (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    onClick={() => {
                      if (!checked) void setModel(conversationId, m.value);
                    }}
                    className="flex min-h-8 w-full cursor-default items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[13px] font-medium text-text outline-none transition-colors duration-150 hover:bg-surface-hover focus-visible:bg-surface-hover"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{modelOptionName(m)}</span>
                      {m.description && <span className="truncate text-[11px] font-normal text-text-3">{m.description}</span>}
                    </span>
                    {checked && <Check size={13} strokeWidth={2.5} aria-hidden className="shrink-0 text-primary" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <>
              <div role="note" className="px-2.5 py-1.5 text-[11.5px] leading-snug text-text-3">
                {account
                  ? `${account.alias}'s model list appears once MuxCode has checked the account.`
                  : 'Pick an account for this session to see its models.'}
              </div>
              {account && (
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void refreshAccount(account.id)}
                  className="flex h-8 items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px] font-medium text-text outline-none hover:bg-surface-hover focus-visible:bg-surface-hover disabled:opacity-45"
                >
                  <RotateCw size={15} strokeWidth={2} aria-hidden className="text-text-3" />
                  Check {account.alias} now
                </button>
              )}
            </>
          )}
          {grok ? null : specificOpen ? (
            <div className="flex flex-col gap-1.5 px-2.5 pt-1.5 pb-1" data-testid="specific-model">
              <input
                autoFocus
                value={specificId}
                onChange={(e) => setSpecificId(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitSpecific();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();   // dismiss the input, not the whole popover
                    setSpecificOpen(false);
                    setSpecificId('');
                  }
                }}
                placeholder={exampleModel}
                aria-label="Model id"
                spellCheck={false}
                autoComplete="off"
                className="h-8 w-full rounded-[7px] border border-border bg-surface px-2.5 font-mono text-[12.5px] text-text outline-none placeholder:text-text-3 focus-visible:border-[color-mix(in_srgb,var(--mux-primary)_45%,var(--mux-border-strong))] light:bg-surface-2"
              />
              <div className="flex items-center justify-between gap-2 pl-0.5">
                <span className="text-[11px] text-text-3">e.g. {exampleModel}</span>
                <button
                  type="button"
                  disabled={specificId.trim() === ''}
                  onClick={submitSpecific}
                  className="h-6 rounded-control bg-primary px-2.5 text-[11.5px] font-medium text-on-primary outline-none transition-colors duration-150 hover:bg-primary-hover disabled:opacity-40"
                >
                  Use
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSpecificOpen(true)}
              className="flex min-h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 py-1.5 text-left text-[13px] font-medium text-text-2 outline-none transition-colors duration-150 hover:bg-surface-hover hover:text-text focus-visible:bg-surface-hover"
              data-testid="specific-model-open"
            >
              <Plus size={15} strokeWidth={2} aria-hidden className="shrink-0 text-text-3" />
              Use a specific model…
            </button>
          )}
        </div>
        <div className="flex flex-col gap-2 border-t border-border px-3.5 pt-2.5 pb-3" data-testid="session-effort">
          {/* The control draws the section row itself: "Effort" on the left, the current choice's full name on the right. */}
          <EffortControl
            aria-label="Effort"
            value={effort.effective}
            supported={effort.supported}
            modelName={modelName}
            defaultHint={effort.applied && effort.requested === null ? `The model's default (${effortLabel(effort.applied)})` : undefined}
            onChange={(picked) => void setEffort(conversationId, picked)}
          />
          {PROVIDER_CAPS[provider].ultracode && (
            <UltracodeSwitch on={ultra.on} supported={ultra.supported} onChange={(on) => void setUltracode(conversationId, on)} />
          )}
          <p
            role={note.tone === 'warning' ? 'status' : undefined}
            title={'title' in note ? note.title : undefined}
            className={cn('text-[11px] leading-snug', note.tone === 'warning' ? 'text-warning-text' : 'text-text-3')}
            data-testid="session-effort-note"
          >
            {note.text}
          </p>
          {ultraActive && (
            <p className="text-[11px] leading-snug text-text-3" data-testid="session-ultracode-note">
              {ULTRACODE_LABEL}: {ULTRACODE_DESCRIPTION}.
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
