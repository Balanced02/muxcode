// The status bar's key legend (DESIGN §6.8 Inbox, §7): the keys that work on the selected item right now (keyMapFor → legendFor), and
// "? all keys" — a popover with the whole map. Narrow status bars keep "move", the first two plain keys of the item (one at the floor)
// and "?".

import { Keyboard } from 'lucide-react';
import { cn } from '../../../lib/cn';
import { Kbd } from '../../ui/Kbd';
import { Popover, PopoverAnchor, PopoverBody, PopoverContent, PopoverHeader } from '../../ui/Popover';
import type { InboxAction } from './inboxKeys';

/** Every inbox key, for the "all keys" popover (DESIGN §7 Mission Control inbox). */
export const ALL_INBOX_KEYS: readonly [string, string][] = [
  ['j  ↓', 'Next item'],
  ['k  ↑', 'Previous item'],
  ['Home  End', 'First / last item (in the queue)'],
  ['↵  →', 'On a row: go to its card (one pane: open it)'],
  ['a', 'Allow · approve the plan (except one Claude Code asks you to confirm deliberately)'],
  ['⇧A', "The request's own rule (Always allow…), when Claude Code offers one · approve, keep asking"],
  ['d', 'Deny · keep planning'],
  ['1–9', 'Pick an option of the question'],
  ['1  2', 'Limit: continue on another account · resume at reset'],
  ['↵', 'Send the answers'],
  ['s', 'Skip the question'],
  ['r', 'Reply: a note, feedback, an other answer or a message'],
  ['c', 'Write the commit message'],
  ['x', 'Dismiss the error'],
  ['o', 'Open the session'],
  ['?', 'Show these keys'],
  ['esc', 'Back (one pane: to the queue first); in a field, back to the queue'],
  ['⌘[', 'Back'],
  ['⌘↵', 'In the reply box: send now'],
];

export interface LegendEntry {
  glyph: string;
  label: string;
  action: InboxAction;
}

export function KeyLegend({ entries, helpOpen, onHelpOpenChange }: { entries: LegendEntry[]; helpOpen: boolean; onHelpOpenChange(open: boolean): void }) {
  let kindIndex = 0;
  return (
    <Popover open={helpOpen} onOpenChange={onHelpOpenChange}>
      <PopoverAnchor asChild>
        <div className="flex min-w-0 shrink-[0.001] items-center gap-3 overflow-hidden" data-testid="inbox-legend">
          <Keyboard size={13} aria-hidden className="shrink-0 text-text-2" />
          {entries.map((e) => {
            const core = e.action === 'next' || e.action === 'help';
            // The ⇧ variants (always allow, approve but keep asking) yield to the plain pair, so a narrow bar still says "a allow ·
            // d deny" — the same two keys the selected row wears. At the 520 px floor only the first stays: the longest pair ("1 continue
            // on claude · 2 resume at 6:05 PM") plus a 132 px account alert needs ~600 px, and the legend must never clip "? all keys".
            // The legend all but never shrinks (0.001): the alert beside it truncates first, down to its own 132 px floor.
            const variant = e.action === 'alwaysAllow' || e.action === 'approveAsk';
            const rank = core ? -1 : variant ? 9 : kindIndex++;
            const hide = rank >= 2 ? '@max-[700px]/status:hidden' : rank === 1 ? '@max-[600px]/status:hidden' : undefined;
            return (
              <span key={`${e.action}-${e.glyph}`} className={cn('inline-flex shrink-0 items-center gap-[5px]', hide)}>
                {e.glyph.split(' ').map((g) => (
                  <Kbd key={g} className={cn('h-4 min-w-4 px-1 text-[10px]', /^[a-z]$/.test(g) && 'font-sans text-[10.5px] font-medium')}>{g}</Kbd>
                ))}
                {e.action === 'help' ? (
                  <button type="button" onClick={() => onHelpOpenChange(!helpOpen)} className="rounded-chip hover:text-text-2 hover:underline" aria-haspopup="dialog" aria-expanded={helpOpen}>
                    {e.label}
                  </button>
                ) : (
                  e.label
                )}
              </span>
            );
          })}
        </div>
      </PopoverAnchor>
      <PopoverContent side="top" align="start" width="lg" aria-label="Inbox keys" data-testid="inbox-keys-popover">
        <PopoverHeader icon={<Keyboard size={15} aria-hidden />} title="Inbox keys" subtitle="Single keys work when you're not typing" />
        <PopoverBody className="gap-0 py-2">
          <table className="w-full text-[12px]">
            <tbody>
              {ALL_INBOX_KEYS.map(([k, label]) => (
                <tr key={`${k}-${label}`} className="h-7">
                  <td className="w-[92px] pr-3 align-middle whitespace-nowrap">
                    <span className="inline-flex gap-1">{k.split('  ').map((g) => <Kbd key={g}>{g}</Kbd>)}</span>
                  </td>
                  <td className="align-middle text-text-2">{label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </PopoverBody>
      </PopoverContent>
    </Popover>
  );
}
