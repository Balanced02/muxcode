// New session popover (DESIGN §6.4; A J0H63): session name, "Create git worktree" + mono branch `session/<slug>` "from <base>",
// account select (monogram, alias, "2 MCP servers · linear, github"), model select (the chosen account's CLI initialize models; other
// accounts say when they lack the chosen model), info note, Cancel / Create session ⌘↵ → conversations.create
// → #/s/<id>. App mounts it from uiStore.newSession (⌘⇧N, sidebar, palette); it anchors to the element that opened it
// (projectActions.setNewSessionAnchor), else floats under the title bar. In a session window (DESIGN §6.20) the new session opens in a
// window of its own beside that one instead (lib/sessionWindows openNewSessionBeside).

import * as RadixMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, GitBranch, Info, SquarePlus } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { EffortLevel, McpServerInfo, PermissionMode } from '@shared/models';
import { accountAvailability } from '@shared/accounts';
import { ULTRACODE_DESCRIPTION, ULTRACODE_LABEL, effortLabel } from '@shared/effort';
import { DEFAULT_MODES, MODE_META } from '@shared/permissionModes';
import { homeDefaultModel } from '@shared/modelNames';
import { effectiveModeFor, permissionModeUnavailableReason, PROVIDER_CAPS, providerOf } from '@shared/providers';
import { effortView, ultracodeView } from '../../lib/effort';
import { EffortControl } from '../session/EffortControl';
import { UltracodeSwitch } from '../session/UltracodeSwitch';
import { api, errorMessage } from '../../lib/api';
import { cn } from '../../lib/cn';
import { tildify } from '../../lib/format';
import { DEFAULT_MODEL_VALUE, findModelOption, modelAvailableOn, modelOptionName } from '../../lib/models';
import { openNewSessionBeside, showSessionWindow } from '../../lib/sessionWindows';
import { isProjectOut } from '../../state/windowsStore';
import { shortcutGlyph } from '../../lib/shortcuts';
import { isProjectWindow, isSessionWindow } from '../../lib/windowMode';
import { useAccountsStore } from '../../state/accountsStore';
import { useAppStore } from '../../state/appStore';
import { useProject, useProjectsStore } from '../../state/projectsStore';
import { useUiStore } from '../../state/uiStore';
import { useUsageStore } from '../../state/usageStore';
import { AccountMonogram } from '../ui/Account';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Controls';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { Popover, PopoverAnchor, PopoverBody, PopoverContent, PopoverFooter, PopoverHeader } from '../ui/Popover';
import { Select, type SelectOption } from '../ui/Select';
import { accountSelectable, branchNameError, defaultAccountFor, defaultBranchFor, mcpSummary, worktreeSupport } from './newSessionModel';
import { cssEscape, newSessionAnchorKey, setNewSessionAnchor } from './projectActions';

export interface NewSessionPopoverProps {
  projectId: string;
  open: boolean;
  onOpenChange(open: boolean): void;
}

type Side = 'right' | 'bottom';

function findAnchor(projectId: string): HTMLElement | null {
  const q = (key: string) => document.querySelector<HTMLElement>(`[data-new-session-anchor="${cssEscape(key)}"]`);
  for (const key of [newSessionAnchorKey(), `group:${projectId}`, 'top']) {
    const el = q(key);
    if (el && el.getBoundingClientRect().width > 0) return el;
  }
  return null;
}

/** Floating position when nothing in the window can anchor it (sidebar hidden): centred under the title bar. */
function fallbackRect(): DOMRect {
  const x = Math.max(16, window.innerWidth / 2 - 173);
  const y = 52;
  return { x, y, left: x, top: y, right: x, bottom: y, width: 0, height: 0, toJSON: () => ({}) } as DOMRect;
}

export function NewSessionPopover({ projectId, open, onOpenChange }: NewSessionPopoverProps) {
  const project = useProject(projectId);
  const accounts = useAccountsStore((s) => s.accounts);
  const usage = useUsageStore((s) => s.states);
  const home = useAppStore((s) => s.appInfo?.home);
  /** The Mac runs Grok sessions (AppInfo.grokBinary present, ARCHITECTURE §2e): a Grok account may start one. */
  const grokSessions = useAppStore((s) => s.appInfo?.grokBinary !== undefined);
  const copilotSessions = useAppStore((s) => s.appInfo?.copilotBinary !== undefined);
  const codexSessions = useAppStore((s) => s.appInfo?.codexBinary !== undefined);
  const navigate = useUiStore((s) => s.navigate);

  const [name, setName] = useState('');
  const [worktree, setWorktree] = useState(false);
  const [branch, setBranch] = useState(defaultBranchFor(''));
  const [branchEdited, setBranchEdited] = useState(false);
  const [base, setBase] = useState<string>();
  const [branches, setBranches] = useState<{ local: string[]; current?: string } | null>(null);
  /** null while git.branches is loading; `ok: false` with a reason when no worktree can be created from this folder. */
  const [repo, setRepo] = useState<{ ok: boolean; reason?: string } | null>(null);
  const [accountId, setAccountId] = useState<string>();
  const [model, setModel] = useState<string>();
  /** The effort level picked in this popover; undefined = settings.defaultEffort (null = the model's default). */
  const [effortPick, setEffortPick] = useState<EffortLevel | null | undefined>();
  /** The Ultracode switch (independent of the level); it only counts on a model that can run it. */
  const [ultracodePick, setUltracodePick] = useState(false);
  const settings = useAppStore((s) => s.settings);
  /** Permission mode for the new session; starts from settings.defaultPermissionMode. */
  const [modePick, setModePick] = useState<PermissionMode>('default');
  const [mcp, setMcp] = useState<Record<string, McpServerInfo[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [side, setSide] = useState<Side>('right');
  const anchorEl = useRef<HTMLElement | null>(null);
  const virtualRef = useRef({ getBoundingClientRect: () => anchorEl.current?.getBoundingClientRect() ?? fallbackRect() });
  const nameRef = useRef<HTMLInputElement>(null);
  // ⌘↵ twice (or ⌘↵ + click) before the re-render must not create two sessions (and two worktrees).
  const creating = useRef(false);
  /** Closed by a successful create: focus goes to the new session's composer, not back to the element that opened the popover. */
  const created = useRef(false);
  const branchId = useId();

  // Reset the form and resolve the anchor each time it opens.
  useEffect(() => {
    if (!open) {
      setNewSessionAnchor('top');
      return;
    }
    const el = findAnchor(projectId);
    anchorEl.current = el;
    setSide(el ? (el.dataset.newSessionSide === 'bottom' ? 'bottom' : 'right') : 'bottom');
    setName('');
    setWorktree(false);
    setBranch(defaultBranchFor(''));
    setBranchEdited(false);
    setBusy(false);
    setError(undefined);
    created.current = false;
    setBranches(null);
    setRepo(null);
    setModel(undefined);   // each open starts on the account's default model
    setEffortPick(undefined);
    setUltracodePick(false);   // … and on the default effort for new sessions
    // Read the stores at open time without subscribing: the default is chosen once per open.
    const p = useProjectsStore.getState().projects.find((x) => x.id === projectId);
    const openSettings = useAppStore.getState().settings;
    setAccountId(defaultAccountFor(useAccountsStore.getState().accounts, useUsageStore.getState().states, p, openSettings, undefined,
      useAppStore.getState().appInfo?.grokBinary !== undefined, useAppStore.getState().appInfo?.copilotBinary !== undefined,
      useAppStore.getState().appInfo?.codexBinary !== undefined));
    setModePick(openSettings?.defaultPermissionMode ?? 'default');
  }, [open, projectId]);

  // Branches (worktree base) and MCP servers per account for this project's cwd.
  const projectPath = project?.path;
  useEffect(() => {
    if (!open || !projectPath) return;
    let live = true;
    api.git.branches(projectPath).then(
      (b) => {
        if (!live) return;
        const support = worktreeSupport(b);
        setBranches(b);
        setRepo(support);
        setBase(b.current ?? b.local[0] ?? 'main');
        if (!support.ok) setWorktree(false);
      },
      () => {
        if (!live) return;
        setRepo({ ok: false, reason: 'not a git repository' });
        setWorktree(false);
      },
    );
    for (const a of useAccountsStore.getState().accounts) {
      api.accounts.mcpServers(a.id, projectPath).then(
        (servers) => live && setMcp((prev) => ({ ...prev, [a.id]: servers })),
        () => undefined,
      );
    }
    return () => {
      live = false;
    };
  }, [open, projectPath]);

  useEffect(() => {
    if (!branchEdited) setBranch(defaultBranchFor(name));
  }, [name, branchEdited]);

  const selected = accounts.find((a) => a.id === accountId);
  const selectedModels = selected?.models;
  // A Grok account's session has no Ultracode (Claude Code's own, ARCHITECTURE §2e): the effort scale ends at its last level.
  const selectedProvider = providerOf(selected);
  const ultracodeOffered = PROVIDER_CAPS[selectedProvider].ultracode;
  // … and Ask and Bypass only (§2e): a default mode Grok lacks starts the session in the Ask it would run as (effectiveModeFor).
  const mode = effectiveModeFor(selectedProvider, modePick);

  // The model list is the chosen account's own: keep the pick when that account offers it, else its plan default (a Grok home's own
  // default model, which its list marks rather than lists as `default`).
  useEffect(() => {
    if (!open) return;
    const list = selectedModels ?? [];
    setModel((m) => (m && list.some((x) => x.value === m) ? m
      : list.some((x) => x.value === DEFAULT_MODEL_VALUE) ? DEFAULT_MODEL_VALUE : homeDefaultModel(list) ?? list[0]?.value));
  }, [open, accountId, selectedModels]);
  const chosenModel = model && model !== DEFAULT_MODEL_VALUE ? model : undefined;
  const chosenModelName = chosenModel ? modelOptionName(findModelOption(selectedModels, chosenModel) ?? { value: chosenModel }) : undefined;
  // Effort: settings.defaultEffort until picked here (null = the model's default), clamped to the chosen model on the chosen account.
  // Ultracode is its own switch (§5.8): it runs at whatever level is picked and only counts on a model that can run it — changing the
  // model to an xhigh-incapable one leaves the switch off and disabled, not a stale request.
  const effortRequest = effortPick === undefined ? settings?.defaultEffort : effortPick;
  const effort = effortView({ models: selectedModels, model: chosenModel, requested: effortRequest });
  const ultracodeSupported = ultracodeView({ models: selectedModels, model: chosenModel, requested: ultracodePick }).supported;
  const ultracode = ultracodeOffered && ultracodePick && ultracodeSupported;
  const effortValue = effort.effective;
  const effortModelName = chosenModelName ?? modelOptionName(findModelOption(selectedModels, DEFAULT_MODEL_VALUE) ?? { value: 'the default model' });
  const branchError = worktree ? branchNameError(branch.trim(), branches?.local ?? []) : undefined;
  const selectable = selected ? accountSelectable(selected, usage[selected.id], project, grokSessions, copilotSessions, codexSessions).ok : false;
  const selectedAvailability = selected ? accountAvailability(selected, usage[selected.id]) : undefined;
  const canCreate = !!project && selectable && !branchError && !busy && (!worktree || repo?.ok === true);
  const noUsableAccount = accounts.length > 0 && !accounts.some((a) => accountSelectable(a, usage[a.id], project, grokSessions, copilotSessions, codexSessions).ok);

  const options: SelectOption[] = useMemo(
    () =>
      accounts.map((a) => {
        const check = accountSelectable(a, usage[a.id], project, grokSessions, copilotSessions, codexSessions);
        const availability = accountAvailability(a, usage[a.id]);
        const servers = mcp[a.id] ?? a.mcpServers;
        const base = !check.ok ? check.reason : availability.kind === 'limited' ? `${availability.label} · ${mcpSummary(servers)}` : mcpSummary(servers);
        const description = check.ok && chosenModelName && modelAvailableOn(a, chosenModel) === false ? `${base} · no ${chosenModelName}` : base;
        return {
          value: a.id,
          label: <span className="font-mono text-[12px]">{a.alias}</span>,
          textValue: a.alias,
          description,
          disabled: !check.ok,
          leading: <AccountMonogram account={a} size={26} decorative />,
        };
      }),
    [accounts, usage, project, mcp, chosenModel, chosenModelName, grokSessions, copilotSessions, codexSessions],
  );

  const create = async () => {
    if (!canCreate || !accountId || !project || creating.current) return;
    creating.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const conversation = await api.conversations.create(project.id, {
        accountId,
        ...(chosenModel ? { model: chosenModel } : {}),
        permissionMode: mode,
        // Untouched: main applies settings.defaultEffort with the same clamp; a pick (Default = null) is sent as picked.
        ...(effortPick !== undefined ? { effort: effort.effective } : {}),
        title: name.trim().replace(/\s+/g, ' ') || undefined,
        worktree: worktree ? { branch: branch.trim(), baseBranch: base } : undefined,
      });
      // Ultracode is a session flag, not a create option (§4 CreateConversationOptions): the fresh conversation gets it before it ever
      // spawns, which re-applies it like any other spawn (§5.8). A refusal must not lose the session just created — it notices instead.
      if (ultracode) {
        await api.conversations.setUltracode(conversation.id, true).catch((err: unknown) => {
          useAppStore.getState().pushNotice({ level: 'error', message: "Couldn't turn on ultracode for the new session", detail: errorMessage(err) });
        });
      }
      created.current = true;
      onOpenChange(false);
      if (isSessionWindow()) {
        // In a session window the new session opens in a window of its own beside this one, on this desktop (DESIGN §6.20).
        void openNewSessionBeside(conversation.id);
        return;
      }
      if (!isProjectWindow() && isProjectOut(project.id)) {
        // The project is out in a window of its own (DESIGN §6.21): its new session is that window's, brought forward at it.
        void showSessionWindow(conversation.id);
        return;
      }
      navigate({ name: 'session', conversationId: conversation.id, tab: 'chat' });
      useUiStore.getState().focusComposer(conversation.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      creating.current = false;
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.stopPropagation();
      void create();
    }
  };

  const path = project ? tildify(project.path, home) : '';

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor virtualRef={virtualRef} />
      <PopoverContent
        side={side}
        align="start"
        sideOffset={side === 'right' ? 10 : 6}
        aria-label={project ? `New session in ${project.name}` : 'New session'}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          nameRef.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (created.current) return;   // the new session's composer takes the focus (uiStore.focusComposer)
          if (anchorEl.current?.matches('button, [tabindex]')) anchorEl.current.focus({ preventScroll: true });
        }}
        onInteractOutside={(e) => {
          // Clicking the element that opened it toggles it (its own click handler closes it).
          if (anchorEl.current && e.target instanceof Node && anchorEl.current.contains(e.target)) e.preventDefault();
        }}
        onKeyDown={onKeyDown}
        data-testid="new-session-popover"
      >
        <PopoverHeader
          icon={<SquarePlus size={14} strokeWidth={2} aria-hidden />}
          title="New session"
          subtitle={project ? `in ${project.name} · ${path}` : 'Project not found'}
          aside={shortcutGlyph('newSession')}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <PopoverBody className="gap-[13px]">
            <div className="flex flex-col gap-1.5">
              <FieldLabel htmlFor={`${branchId}-name`}>Session name</FieldLabel>
              <input
                id={`${branchId}-name`}
                ref={nameRef}
                value={name}
                placeholder="Named from your first message if left empty"
                autoComplete="off"
                spellCheck={false}
                maxLength={200}
                onChange={(e) => setName(e.target.value)}
                className="selectable h-[33px] w-full rounded-control border border-input-border bg-bg px-2.5 text-[12.5px] text-text outline-none transition-colors duration-150 placeholder:text-text-4 focus:border-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <FieldLabel as="div">Worktree</FieldLabel>
              <label className={cn('flex items-center gap-2 text-[12px] text-text', repo?.ok === false && 'opacity-60')}>
                <Checkbox checked={worktree} onCheckedChange={setWorktree} disabled={repo?.ok === false} />
                <span>Create git worktree</span>
                {repo?.ok === false && repo.reason && <span className="text-[11px] text-text-3">· {repo.reason}</span>}
              </label>
              <div
                className={cn(
                  'flex h-[29px] items-center gap-[7px] rounded-control border bg-bg pr-1 pl-2.5 transition-colors duration-150',
                  branchError ? 'border-error' : 'border-border focus-within:border-primary',
                  !worktree && 'opacity-50',
                )}
              >
                <GitBranch aria-hidden size={11} className="shrink-0 text-text-3" />
                <input
                  id={`${branchId}-branch`}
                  value={branch}
                  disabled={!worktree}
                  aria-label="Worktree branch"
                  aria-invalid={branchError ? true : undefined}
                  aria-describedby={branchError ? `${branchId}-branch-error` : undefined}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    setBranch(e.target.value);
                    setBranchEdited(true);
                  }}
                  className="selectable h-full min-w-0 flex-1 bg-transparent font-mono text-[11px] text-text-2 outline-none focus:text-text disabled:cursor-default"
                />
                <BaseBranchMenu base={base} branches={branches?.local ?? []} disabled={!worktree || repo?.ok !== true} onChange={setBase} />
              </div>
              {branchError && (
                <p id={`${branchId}-branch-error`} role="alert" className="text-[11px] text-error">
                  {branchError}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <FieldLabel as="div">Account for this session</FieldLabel>
              <Select
                size="rich"
                aria-label="Account for this session"
                value={accountId}
                onValueChange={setAccountId}
                options={options}
                placeholder={accounts.length ? 'Choose an account' : 'No accounts connected'}
                disabled={accounts.length === 0}
              />
              {selected && selectable && selectedAvailability?.kind === 'limited' && (
                <p role="status" className="text-[11px] leading-snug text-warning" data-testid="new-session-limited">
                  {selected.alias} is {selectedAvailability.label.charAt(0).toLowerCase()}{selectedAvailability.label.slice(1)}. It can't take new requests until the limit resets.
                </p>
              )}
              {noUsableAccount && (
                <p role="status" className="text-[11px] leading-snug text-warning">
                  No connected account can start sessions in this project. Reconnect an account or change the project's allowed accounts.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <FieldLabel as="div">Model</FieldLabel>
              <Select
                aria-label="Model"
                value={model}
                // Radix's hidden form <select> can report '' before the items mount: never clear the pick that way.
                onValueChange={(v) => v && setModel(v)}
                options={(selectedModels ?? []).map((m) => ({ value: m.value, label: modelOptionName(m), textValue: modelOptionName(m), description: m.description }))}
                placeholder={selected ? 'Account default' : 'Choose an account first'}
                disabled={!selectedModels?.length}
              />
              {selected && !selectedModels?.length && (
                <p role="status" className="text-[11px] leading-snug text-text-3">
                  {selected.alias}'s models appear once MuxCode has checked the account; the session starts on its default model.
                </p>
              )}
            </div>

            <div className="flex flex-col gap-1.5" data-testid="new-session-effort">
              <EffortControl
                aria-label="Effort"
                // The control draws the field's own label row, with the current choice's full name opposite it.
                heading={<FieldLabel as="div">Effort</FieldLabel>}
                value={effortValue}
                supported={effort.supported}
                modelName={effortModelName}
                disabled={!selected}
                onChange={setEffortPick}
              />
              {ultracodeOffered && <UltracodeSwitch on={ultracodePick} supported={ultracodeSupported} disabled={!selected} onChange={setUltracodePick} />}
              {effort.supported.length === 0 ? (
                <p className="text-[11px] leading-snug text-text-3">{effortModelName} has no effort setting.</p>
              ) : effort.loweredForModel && effort.requested && effort.effective ? (
                <p role="status" className="text-[11px] leading-snug text-warning-text">
                  {effortLabel(effort.requested)} isn't available for {effortModelName}; {effortLabel(effort.effective)} is used.
                </p>
              ) : null}
              {ultracode && <p className="text-[11px] leading-snug text-text-3">{ULTRACODE_LABEL}: {ULTRACODE_DESCRIPTION}.</p>}
            </div>

            <div className="flex flex-col gap-1.5">
              <FieldLabel as="div">Permission mode</FieldLabel>
              <Select
                aria-label="Permission mode"
                value={mode}
                onValueChange={(v) => v && setModePick(v as PermissionMode)}
                options={[...DEFAULT_MODES, ...(settings?.allowBypassPermissions ? (['bypassPermissions'] as const) : [])].map((m) => {
                  const unavailable = permissionModeUnavailableReason(m, selectedProvider);
                  return {
                    value: m,
                    label: MODE_META[m].title,
                    textValue: MODE_META[m].title,
                    description: unavailable ?? MODE_META[m].description,
                    ...(unavailable ? { disabled: true } : {}),
                  };
                })}
              />
            </div>

            <p className="flex gap-2 pt-0.5 text-[10.5px] leading-[1.5] text-text-3">
              <Info aria-hidden size={12} className="mt-px shrink-0 text-text-4" />
              <span>Sessions in the same project can run on different accounts. MCP servers come from the account you pick here.</span>
            </p>

            {error && (
              <p role="alert" className="selectable text-[11.5px] leading-snug text-error">
                {error}
              </p>
            )}
          </PopoverBody>
          <PopoverFooter>
            <Button variant="secondary" size="sm" className="bg-transparent" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" size="sm" shortcut="⌘↵" disabled={!canCreate} loading={busy}>
              Create session
            </Button>
          </PopoverFooter>
        </form>
      </PopoverContent>
    </Popover>
  );
}

function FieldLabel({ children, htmlFor, as = 'label' }: { children: ReactNode; htmlFor?: string; as?: 'label' | 'div' }) {
  const cls = 'text-[10.5px] font-semibold tracking-[0.03em] text-text-3';
  return as === 'label' ? (
    <label htmlFor={htmlFor} className={cls}>
      {children}
    </label>
  ) : (
    <div className={cls}>{children}</div>
  );
}

function BaseBranchMenu({ base, branches, disabled, onChange }: { base?: string; branches: string[]; disabled: boolean; onChange(b: string): void }) {
  const list = base && !branches.includes(base) ? [base, ...branches] : branches;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <button
          type="button"
          aria-label={`Base branch: ${base ?? 'current'}`}
          className="inline-flex h-[21px] max-w-[130px] shrink-0 items-center gap-1 rounded-[5px] px-1.5 text-[10px] text-text-4 transition-colors duration-150 hover:bg-surface-3 hover:text-text-2 disabled:pointer-events-none"
        >
          <span className="truncate">from {base ?? 'current'}</span>
          <ChevronDown aria-hidden size={10} className="shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[280px] min-w-[200px] overflow-y-auto">
        <DropdownMenuLabel>Create from</DropdownMenuLabel>
        <RadixMenu.RadioGroup value={base} onValueChange={onChange}>
          {list.map((b) => (
            <RadixMenu.RadioItem
              key={b}
              value={b}
              className="flex h-8 cursor-default items-center gap-2.5 rounded-[7px] px-2.5 font-mono text-[12px] text-text outline-none select-none data-[highlighted]:bg-surface-hover"
            >
              <span className="min-w-0 flex-1 truncate">{b}</span>
              <RadixMenu.ItemIndicator>
                <Check aria-hidden size={13} strokeWidth={2.5} className="text-primary" />
              </RadixMenu.ItemIndicator>
            </RadixMenu.RadioItem>
          ))}
        </RadixMenu.RadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
