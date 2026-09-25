// One phase of a workflow (or the "Agents" column of standalone sub-agents) in the Graph (DESIGN §6.1 "Agents view styles"):
// a header with the phase number, title, "k of n done so far" and a done / live / failed / queued bar, then its items — the folded
// "✓ N done" stack, the agent cards in slot order, and "+N queued" past the first three ghosts. Failed agents never fold.
// The column is a list (aria-label "Phase 1 Implement, 1 of 3 done so far"); every item is a list item holding one button.

import { Check, ChevronDown, ChevronUp, Plus } from 'lucide-react';
import { cn } from '../../../../lib/cn';
import { Tooltip } from '../../../ui/Tooltip';
import type { AgentsScope, PhaseColumn as PhaseColumnModel } from '@shared/agents/viewModel';
import { AgentCard, CompactAgentCard, StandardAgentCard } from './AgentCard';
import type { ColumnLayout, GraphDensity, GraphItem } from './graphLayout';

export interface PhaseColumnProps {
  column: PhaseColumnModel;
  layout: ColumnLayout;
  scope: AgentsScope;
  density: Exclude<GraphDensity, 'rail'>;
  now: number;
  openKey?: string;
  tabIndexFor(id: string): number;
  onOpen(key: string): void;
  onToggleDone(columnKey: string): void;
  onToggleQueued(columnKey: string): void;
}

/** "Phase 1 Implement, 1 of 3 done so far" / "Agents, 2 of 5 done". */
export function columnLabel(c: PhaseColumnModel): string {
  return `${c.index >= 0 ? `Phase ${c.index + 1} ` : ''}${c.title}, ${c.progressLabel}`;
}

export function ProgressBar({ column, className }: { column: PhaseColumnModel; className?: string }) {
  const c = column.counts;
  const total = Math.max(1, c.total);
  const live = c.working + c.quiet + c.paused;
  const parts: [number, string][] = [
    [c.done, 'bg-success'],
    [live, 'bg-primary'],
    [c.failed, 'bg-error'],
    [c.queued + c.stopped, 'bg-surface-3'],
  ];
  return (
    <span aria-hidden className={cn('flex h-0.5 w-full overflow-hidden rounded-full bg-surface-2', className)}>
      {parts.map(([n, cls], i) => (n > 0 ? <span key={i} className={cls} style={{ width: `${(n / total) * 100}%` }} /> : null))}
    </span>
  );
}

/**
 * The column header. The phase title always keeps its room: the Hide / Show toggle is a small "✓ N ⌃" chip (its words are the
 * tooltip and the accessible name — a bare chevrons icon read as a close ×), and a standard or compact column (268 / 244 px) puts
 * "k of n done so far" on its own line instead of squeezing the title out.
 */
function ColumnHeader({ column, layout, compact, onToggleDone }: { column: PhaseColumnModel; layout: ColumnLayout; compact: boolean; onToggleDone(): void }) {
  const title = (
    <span className="min-w-0 truncate text-[13px] leading-4 font-semibold text-text" title={column.detail ? undefined : column.title}>{column.title}</span>
  );
  const progress = (
    <span className={cn('shrink-0 font-mono text-text-3 tabular', compact ? 'text-[10px] leading-3' : 'text-[10.5px]')} data-testid="column-progress">
      {column.progressLabel}
    </span>
  );
  const toggleLabel = layout.doneFolded ? `Show ${column.done} done` : `Hide ${column.done} done`;
  const ToggleIcon = layout.doneFolded ? ChevronDown : ChevronUp;
  return (
    <div className={cn('flex flex-col justify-center px-3', compact ? 'gap-[3px]' : 'gap-1.5')} style={{ height: layout.header.h }}>
      <div className="flex h-5 min-w-0 items-center gap-2">
        {column.number && (
          <span className="shrink-0 rounded-[5px] border border-border px-1 font-mono text-[10px] leading-[15px] text-text-3">{column.number}</span>
        )}
        <span className="flex min-w-0 flex-1">
          {column.detail ? (
            <Tooltip content={`${column.title}: ${column.detail}`}>
              <span tabIndex={-1} className="flex min-w-0 outline-none">{title}</span>
            </Tooltip>
          ) : (
            title
          )}
        </span>
        {!compact && progress}
        {column.done > 0 && (
          <Tooltip content={toggleLabel}>
            <button
              type="button"
              onClick={onToggleDone}
              aria-label={toggleLabel}
              aria-expanded={!layout.doneFolded}
              className="flex h-5 shrink-0 items-center gap-0.5 rounded-[5px] px-1 font-mono text-[10px] text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
              data-testid="done-toggle"
            >
              <Check size={10} strokeWidth={2.5} aria-hidden className="text-success" />
              <span aria-hidden className="tabular">{column.done}</span>
              <ToggleIcon size={11} aria-hidden />
            </button>
          </Tooltip>
        )}
      </div>
      {compact && progress}
      <ProgressBar column={column} />
    </div>
  );
}

export function StackRow({ item, navId, tabIndex, onToggle }: { item: Extract<GraphItem, { kind: 'done-stack' | 'queued-stack' }>; navId: string; tabIndex: number; onToggle(): void }) {
  const done = item.kind === 'done-stack';
  return (
    <button
      type="button"
      data-nav-id={navId}
      data-testid={done ? 'done-stack' : 'queued-stack'}
      tabIndex={tabIndex}
      aria-expanded={false}
      onClick={onToggle}
      aria-label={done ? `${item.count} done, show them` : `${item.count} more queued, show them`}
      className={cn(
        'flex h-full w-full items-center gap-2 rounded-[8px] border px-2.5 text-left text-[11.5px] font-medium outline-none transition-colors',
        'focus-visible:ring-2 focus-visible:ring-[var(--mux-focus)]',
        done
          ? 'border-border-soft bg-surface text-success-text hover:border-border light:border-border'
          : 'border-dashed border-border-strong bg-transparent text-text-3 hover:text-text-2',
      )}
    >
      {done ? <Check size={13} strokeWidth={2.5} aria-hidden /> : <Plus size={13} aria-hidden />}
      {done ? `${item.count} done` : `${item.count} queued`}
    </button>
  );
}

const CARD = { full: AgentCard, monitor: StandardAgentCard, row: CompactAgentCard } as const;

export function PhaseColumn({ column, layout, scope, density, now, openKey, tabIndexFor, onOpen, onToggleDone, onToggleQueued }: PhaseColumnProps) {
  const compact = density !== 'full';
  const { rect } = layout;
  return (
    <div
      className="absolute rounded-[12px] border border-border-soft bg-[color-mix(in_srgb,var(--mux-surface)_45%,transparent)] light:border-border"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      data-column={column.key}
      data-status={column.status}
    >
      <ColumnHeader column={column} layout={layout} compact={compact} onToggleDone={() => onToggleDone(column.key)} />
      <div role="list" aria-label={columnLabel(column)} className="absolute inset-x-0 bottom-0" style={{ top: layout.header.h }}>
        {layout.items.map((it) => {
          const style = { left: it.rect.x - rect.x, top: it.rect.y - rect.y - layout.header.h, width: it.rect.w, height: it.rect.h };
          return (
            <div key={it.id} role="listitem" className="absolute" style={style}>
              {it.kind === 'card' ? (
                <Card
                  form={it.form}
                  node={scope.byKey[it.nodeKey]!}
                  now={now}
                  navId={it.id}
                  tabIndex={tabIndexFor(it.id)}
                  selected={openKey === it.nodeKey}
                  onOpen={onOpen}
                />
              ) : (
                <StackRow
                  item={it}
                  navId={it.id}
                  tabIndex={tabIndexFor(it.id)}
                  onToggle={() => (it.kind === 'done-stack' ? onToggleDone(column.key) : onToggleQueued(column.key))}
                />
              )}
            </div>
          );
        })}
      </div>
      {layout.items.length === 0 && (
        <div
          aria-hidden
          className="absolute flex items-center justify-center rounded-[8px] border border-dashed border-border-soft text-[11.5px] text-text-4"
          style={{ left: 12, right: 12, top: layout.header.h + (density === 'full' ? 12 : 10), height: density === 'full' ? 32 : 28 }}
        >
          No agents yet
        </div>
      )}
    </div>
  );
}

/** The card component for an item's form. */
function Card({ form, ...props }: { form: keyof typeof CARD } & Parameters<typeof AgentCard>[0]) {
  const C = CARD[form];
  return <C {...props} />;
}
