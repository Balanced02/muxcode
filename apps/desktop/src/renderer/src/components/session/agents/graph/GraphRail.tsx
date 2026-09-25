// The Graph as a single column (DESIGN §6.1 "Agents view styles"; graph-2d closeup.png): the layout under 640 px, where the graph
// scrolls instead of zooming, and the rail of cards beside the big monitor panel. Rows have fixed heights (graphLayout RAIL): the
// lead, then each phase's header and its agents, with a connector line down a 22 px gutter.
//
// Beside the panel it is a listbox: ArrowUp/Down move the selection and the panel follows it (selection follows focus).

import { Check, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, type KeyboardEvent } from 'react';
import { cn } from '../../../../lib/cn';
import { ClaudeMark } from '../../../ui/Surfaces';
import { lineText, type AgentNode, type AgentsScope } from '@shared/agents/viewModel';
import { NodeMonogram, StateDot, agentStyle } from './agentVisuals';
import type { GraphLayout } from './graphLayout';
import { itemId } from './graphLayout';
import type { GraphKeyboard } from './useGraphKeyboard';
import { columnLabel } from './PhaseColumn';

export interface GraphRailProps {
  scope: AgentsScope;
  layout: GraphLayout;
  /** 'graph': the narrow layout (roving buttons); 'panel': the listbox beside the monitor panel. */
  mode: 'graph' | 'panel';
  openKey?: string;
  keyboard?: GraphKeyboard;
  onOpen(key: string): void;
  onToggleDone?(columnKey: string): void;
  onToggleQueued?(columnKey: string): void;
  accountAlias?: string;
  className?: string;
}

function NodeRow({ node, selected }: { node: AgentNode; selected: boolean }) {
  return (
    <span className="flex h-full w-full items-center gap-2.5 px-2" style={agentStyle(node.color)}>
      <NodeMonogram node={node} size={24} />
      <span className={cn('flex min-w-0 flex-1 flex-col', (node.state === 'queued' || node.state === 'starting') && 'opacity-60')}>
        <span className={cn('truncate text-[12.5px] leading-tight font-semibold', selected ? 'text-text' : 'text-text-2')}>{node.name}</span>
        <span className="truncate text-[11px] text-text-3">{lineText(node.line)}</span>
      </span>
      <StateDot tone={node.tone} pulse />
    </span>
  );
}

export function GraphRail({ scope, layout, mode, openKey, keyboard, onOpen, onToggleDone, onToggleQueued, accountAlias, className }: GraphRailProps) {
  const panel = mode === 'panel';
  // Beside the panel every agent is listed (nothing folds), in display order.
  const nodeKeys = scope.nodes.map((n) => n.key);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // Beside the panel the selected agent stays in view, whether it was picked on a card, with the panel's previous / next buttons or
  // with the arrows here (a crowd of 30 agents does not fit the rail).
  useEffect(() => {
    if (!panel || !openKey) return;
    const el = [...(panelRef.current?.querySelectorAll<HTMLElement>('[data-node-key]') ?? [])].find((e) => e.dataset.nodeKey === openKey);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [panel, openKey]);

  const focusOption = useCallback((root: HTMLElement, key: string) => {
    const el = [...root.querySelectorAll<HTMLElement>('[data-node-key]')].find((e) => e.dataset.nodeKey === key);
    el?.focus({ preventScroll: false });
  }, []);

  // Beside the panel: selection follows focus, so ArrowUp/Down open the previous / next agent.
  const onListboxKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    if (nodeKeys.length === 0) return;
    const i = openKey ? nodeKeys.indexOf(openKey) : -1;
    const next =
      e.key === 'Home' ? 0 : e.key === 'End' ? nodeKeys.length - 1 : Math.min(nodeKeys.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
    const key = nodeKeys[next]!;
    onOpen(key);
    focusOption(e.currentTarget, key);
  };

  const lead = (
    <div
      className="flex h-[52px] items-center gap-2.5 px-2"
      {...(!panel && keyboard
        ? { role: 'group', tabIndex: keyboard.tabIndexFor(itemId.lead), 'data-nav-id': itemId.lead, 'aria-label': `Lead session, ${scope.lead.statusLabel}: ${scope.lead.scopeLine}` }
        : {})}
      data-testid="rail-lead"
    >
      <ClaudeMark size={24} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[12.5px] font-semibold text-text">Lead session</span>
        <span className="truncate text-[11px] text-text-3">{scope.lead.scopeLine}</span>
      </span>
      {accountAlias && <span className="hidden shrink-0 font-mono text-[10.5px] text-text-4 min-[360px]:inline">{accountAlias}</span>}
    </div>
  );

  if (panel) {
    return (
      <div ref={panelRef} className={cn('relative flex min-h-0 flex-col overflow-y-auto', className)} data-testid="graph-rail" data-mode="panel">
        {lead}
        <div role="listbox" aria-label="Agents" aria-orientation="vertical" onKeyDown={onListboxKey} className="relative flex flex-col">
          <span aria-hidden className="absolute top-0 bottom-0 left-[13px] w-px bg-border-soft" />
          {scope.columns.map((col) => {
            const nodes = col.nodeKeys.map((k) => scope.byKey[k]!).filter(Boolean);
            return (
              <div key={col.key} role="group" aria-label={columnLabel(col)}>
                <div aria-hidden className="flex h-[30px] items-center gap-2 pr-2 pl-[22px] text-[11.5px]">
                  {col.number && <span className="rounded-[5px] border border-border px-1 font-mono text-[10px] leading-[15px] text-text-3">{col.number}</span>}
                  <span className="min-w-0 truncate font-semibold text-text-2">{col.title}</span>
                  <span className="ml-auto shrink-0 font-mono text-[10px] text-text-4">{col.progressLabel}</span>
                </div>
                {nodes.map((n) => {
                  const selected = n.key === openKey;
                  return (
                    <div
                      key={n.key}
                      role="option"
                      aria-selected={selected}
                      aria-label={`${n.name}, ${n.stateLabel}, ${lineText(n.line)}`}
                      tabIndex={selected || (!openKey && n.key === nodeKeys[0]) ? 0 : -1}
                      data-node-key={n.key}
                      onClick={() => onOpen(n.key)}
                      className={cn(
                        'ml-[22px] h-[52px] cursor-default rounded-[8px] border outline-none focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)]',
                        selected ? 'border-[color-mix(in_srgb,var(--mux-primary)_45%,var(--mux-border))] bg-surface-2' : 'border-transparent hover:bg-surface-2',
                      )}
                    >
                      <NodeRow node={n} selected={selected} />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={keyboard?.containerRef}
      role="group"
      aria-label={`Agents graph: ${scope.title}`}
      onKeyDown={keyboard?.onKeyDown}
      onFocus={keyboard?.onFocus}
      className={cn('relative min-h-0 flex-1 overflow-y-auto px-3 py-2', className)}
      data-testid="graph-rail"
      data-mode="graph"
    >
      {lead}
      <span aria-hidden className="absolute top-[60px] bottom-2 left-[25px] w-px bg-border-soft" />
      {layout.columns.map((cl) => {
        const col = scope.columns.find((c) => c.key === cl.key)!;
        return (
          <div key={cl.key}>
            <div className="flex h-[30px] items-center gap-2 pl-[22px] text-[11.5px]">
              {col.number && <span className="rounded-[5px] border border-border px-1 font-mono text-[10px] leading-[15px] text-text-3">{col.number}</span>}
              <span className="min-w-0 truncate font-semibold text-text-2">{col.title}</span>
              <span className="ml-auto shrink-0 font-mono text-[10px] text-text-4">{col.progressLabel}</span>
            </div>
            <div role="list" aria-label={columnLabel(col)} className="flex flex-col">
              {cl.items.map((it) => (
                <div key={it.id} role="listitem" className="ml-[22px]" style={{ height: it.rect.h }}>
                  {it.kind === 'card' ? (
                    <button
                      type="button"
                      data-nav-id={it.id}
                      data-node-key={it.nodeKey}
                      data-testid="agent-card"
                      data-state={scope.byKey[it.nodeKey]!.state}
                      tabIndex={keyboard?.tabIndexFor(it.id) ?? 0}
                      aria-label={`${scope.byKey[it.nodeKey]!.name}, ${scope.byKey[it.nodeKey]!.stateLabel}, ${lineText(scope.byKey[it.nodeKey]!.line)}`}
                      onClick={() => onOpen(it.nodeKey)}
                      className="h-full w-full rounded-[8px] text-left outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)]"
                    >
                      <NodeRow node={scope.byKey[it.nodeKey]!} selected={openKey === it.nodeKey} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-nav-id={it.id}
                      data-testid={it.kind === 'done-stack' ? 'done-stack' : 'queued-stack'}
                      tabIndex={keyboard?.tabIndexFor(it.id) ?? 0}
                      onClick={() => (it.kind === 'done-stack' ? onToggleDone?.(it.columnKey) : onToggleQueued?.(it.columnKey))}
                      className={cn(
                        'flex h-full w-full items-center gap-2 rounded-[8px] px-2 text-left text-[11.5px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)]',
                        it.kind === 'done-stack' ? 'text-success-text hover:bg-surface-2' : 'text-text-3 hover:bg-surface-2',
                      )}
                    >
                      {it.kind === 'done-stack' ? <Check size={13} aria-hidden /> : <Plus size={13} aria-hidden />}
                      {it.kind === 'done-stack' ? `${it.count} done` : `${it.count} queued`}
                    </button>
                  )}
                </div>
              ))}
            </div>
            {cl.items.length === 0 && <div className="ml-[22px] flex h-8 items-center px-2 text-[11.5px] text-text-4">No agents yet</div>}
          </div>
        );
      })}
    </div>
  );
}
