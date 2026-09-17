// Session header Model & effort picker (DESIGN §5 header right, §6.1): the pill reads "Opus (1M context) · High" (just the model name when
// the model has no effort setting or nothing is chosen yet). The popover lists the session account's CLI models (with descriptions) and an
// Effort control with the levels that model accepts (others disabled, with a tooltip) plus Default. When the running CLI applies another
// level than the one sent (an organisation cap), it says "Applied: High (capped)".

import { Check, ChevronDown, Plus, RotateCw } from 'lucide-react';
import { useState } from 'react';
import type { Account, Conversation, LiveSessionState } from '@shared/models';
import { effortDescription, effortLabel } from '@shared/effort';
import { cn } from '../../lib/cn';
import { effortView, ultracodeView } from '../../lib/effort';
import { findModelOption, modelLabel, modelOptionName, selectedModelValue } from '../../lib/models';
import { useAccountsStore } from '../../state/accountsStore';
import { useSessionStore } from '../../state/sessionStore';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/Popover';
import { Switch } from '../ui/Controls';
import { Tooltip } from '../ui/Tooltip';
import { EffortControl } from './EffortControl';

export interface ModelEffortPickerProps {
  conversationId: string;
  conversation?: Conversation;
  live?: LiveSessionState;
  account?: Account;
}

export function ModelEffortPicker({ conversationId, conversation, live, account }: ModelEffortPickerProps) {
  const setModel = useSessionStore((s) => s.setModel);
  const setEffort = useSessionStore((s) => s.setEffort);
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
  const setUltracode = useSessionStore((s) => s.setUltracode);
  const refreshAccount = useAccountsStore((s) => s.refresh);
  const refreshing = useAccountsStore((s) => (account ? !!s.refreshing[account.id] : false));
  // Models come only from the session account's CLI initialize response; the running model from system/init (live.model).
  const models = account?.models ?? [];
  const chosen = conversation?.model;
  const running = live?.model;
  const name = modelLabel(chosen, running, models);
  const selected = selectedModelValue(chosen, models);
  const effort = effortView({ models: account?.models, model: chosen ?? running, requested: conversation?.effort, live });
  const ultra = ultracodeView({ models: account?.models, model: chosen ?? running, requested: conversation?.ultracode, live });
  // Ultracode forces xhigh effort (SDK Settings.ultracode), but ONLY on a model that can actually run it — a stored preference on an
  // xhigh-incapable model must not render as an active "Extra high" (the toggle beside it is disabled with "Needs an xhigh-capable model").
  const ultraActive = ultra.on && ultra.supported;
  const effortValue = ultraActive ? 'xhigh' : effort.effective;
  const effortPillLabel = ultraActive ? effortLabel('xhigh') : effort.label;
  const text = effortPillLabel ? `${name} · ${effortPillLabel}` : name;
  // A chosen model is named like the pill (its exact entry, else the id as typed); with none chosen, the running model's family entry.
  const modelName = chosen ? name : modelOptionName(findModelOption(models, running) ?? findModelOption(models, 'default') ?? { value: name, displayName: name });

  const note = ultraActive
    ? { tone: 'muted' as const, text: 'Ultracode runs Extra high effort with workflow orchestration.' }
    : effort.supported.length === 0
      ? { tone: 'muted' as const, text: `${modelName} has no effort setting.` }
      : effort.capped
        ? { tone: 'warning' as const, text: `Applied: ${effort.applied ? effortLabel(effort.applied) : 'none'} (capped)`, title: "Claude Code runs a lower level: the organisation's effort limit for this model." }
        : effort.loweredForModel && effort.requested && effort.effective
          ? { tone: 'warning' as const, text: `${effortLabel(effort.requested)} isn't available for ${modelName}; ${effortLabel(effort.effective)} is used.` }
          : effort.effective
            ? { tone: 'muted' as const, text: effortDescription(effort.effective) }
            : { tone: 'muted' as const, text: effort.applied ? `The model's default (${effortLabel(effort.applied)}).` : "The model's default effort." };

  return (
    <Popover>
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
          {specificOpen ? (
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
                placeholder="claude-opus-4-8"
                aria-label="Model id"
                spellCheck={false}
                autoComplete="off"
                className="h-8 w-full rounded-[7px] border border-border bg-surface px-2.5 font-mono text-[12.5px] text-text outline-none placeholder:text-text-3 focus-visible:border-[color-mix(in_srgb,var(--mux-primary)_45%,var(--mux-border-strong))] light:bg-surface-2"
              />
              <div className="flex items-center justify-between gap-2 pl-0.5">
                <span className="text-[11px] text-text-3">e.g. claude-opus-4-8</span>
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
          <div className="type-section">Effort</div>
          <EffortControl
            aria-label="Effort"
            value={effortValue}
            supported={effort.supported}
            modelName={modelName}
            defaultHint={effort.applied && effort.requested === null ? `The model's default (${effortLabel(effort.applied)})` : undefined}
            onChange={(level) => void setEffort(conversationId, level)}
          />
          <p
            role={note.tone === 'warning' ? 'status' : undefined}
            title={'title' in note ? note.title : undefined}
            className={cn('text-[11px] leading-snug', note.tone === 'warning' ? 'text-warning-text' : 'text-text-3')}
            data-testid="session-effort-note"
          >
            {note.text}
          </p>
        </div>
        <div className="border-t border-border px-3.5 pt-2.5 pb-3" data-testid="session-ultracode">
          <Tooltip content="Needs an xhigh-capable model" side="bottom" disabled={ultra.supported}>
            <div className="min-w-0">
              <Switch
                checked={ultra.on}
                disabled={!ultra.supported}
                onCheckedChange={(on) => void setUltracode(conversationId, on)}
                label="Ultracode"
                description="xhigh effort + workflow orchestration"
                aria-label="Ultracode"
              />
            </div>
          </Tooltip>
        </div>
      </PopoverContent>
    </Popover>
  );
}
