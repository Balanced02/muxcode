// Mission Control inbox keys (DESIGN §6.8 Inbox, §7): the one key map the handler, the status-bar legend, the selected row's key caps
// and every button's aria-keyshortcuts read. Plain keys only (never ⌘/⌃/⌥, so nothing collides with the global ⌘ registry in
// lib/shortcuts), never while typing, never under an open menu or dialog. Esc is not here: it stays R3 "back" (the view only turns
// it into "back to the queue" at one-pane widths). Skip is `s` for the same reason.

import { EDITABLE_SELECTOR, INLINE_LISTBOX_ATTR } from '../../../lib/shortcuts';
import { MAX_OPTION_KEYS } from '../../session/QuestionCard';
import type { InboxItem } from '@shared/inbox/model';

export type InboxAction =
  | 'next' | 'prev' | 'first' | 'last' | 'help' | 'open' | 'openItem'
  | 'allow' | 'alwaysAllow' | 'deny'
  | 'approveAuto' | 'approveAsk' | 'keepPlanning'
  | 'focusReply' | 'focusOther' | 'focusCommit'
  | 'pick' | 'submit' | 'skip'
  | 'continueOn' | 'resumeAtReset' | 'cancelResume' | 'reconnect' | 'dismiss';

export interface KeyBinding {
  /** Normalized key (resolveKey): 'a', 'A' (⇧A), 'd', '1'…'9', 'Enter', '?', 'j', 'ArrowDown', 'Home'… */
  key: string;
  action: InboxAction;
  /** The legend's glyph: 'a', '⇧A', '1–3', '↵', 'j k'. */
  glyph: string;
  /** The legend's label; '' keeps the binding out of the legend (k, the arrows, the second digit…). */
  legend: string;
  /** Answers or changes the session: ignores auto-repeat and waits for the card to be armed (DECISION_ARM_MS). */
  decision: boolean;
  /** Shown as a key cap on the selected row. */
  rowKey?: boolean;
  /** The row's key cap when it differs from the legend glyph ('1' for the '1–3' legend). */
  cap?: string;
  /** Only with focus in the queue listbox (the arrows, Home / End, ↵ open). */
  listboxOnly?: boolean;
  /** `pick`: the option index (0-based). */
  option?: number;
}

export interface KeyMapContext {
  /** suggestionsLabel of the request ("Always allow", "Allow for this session"); ⇧A exists only with it. */
  alwaysLabel?: string;
  /** The best account to continue on (limit / scheduled). */
  bestAlias?: string;
  /** A reset time is known, so "resume at reset" can be armed. */
  canResume: boolean;
  resumeLabel?: string;
  /** The question card has an answer to send. */
  answered: boolean;
  /** Options of the active question. */
  optionCount: number;
  /** The session's account needs signing in again (error: reconnect). */
  accountDisconnected: boolean;
  /** The session's account is at a limit, so a reply cannot go out on it (error: continue on another account instead). */
  accountLimited?: boolean;
  /** `two` panes, or at one-pane widths the `queue` or the `detail`. */
  pane: 'two' | 'queue' | 'detail';
  /** The session is out in a window of its own (DESIGN §6.20): `o` shows that window, and a reply is written there. */
  popped?: boolean;
  /**
   * oneKeyApprove of the request (default true). False for one Claude Code marks default_to_no (TF 5.5): no `a` and no ⇧A, so the row's
   * caps read `d`, and ↵ on the row focuses Deny — the card's primary action then.
   */
  oneKeyApprove?: boolean;
}

const b = (key: string, action: InboxAction, glyph: string, legend: string, o: Partial<KeyBinding> = {}): KeyBinding =>
  ({ key, action, glyph, legend, decision: false, ...o });

const NAV: KeyBinding[] = [
  b('j', 'next', 'j k', 'move'),
  b('k', 'prev', 'k', ''),
  b('ArrowDown', 'next', '↓', '', { listboxOnly: true }),
  b('ArrowUp', 'prev', '↑', '', { listboxOnly: true }),
  b('Home', 'first', 'Home', '', { listboxOnly: true }),
  b('End', 'last', 'End', '', { listboxOnly: true }),
];

/** Every binding for the selected item (undefined: nothing selected yet). The order is the legend's order. */
export function keyMapFor(item: InboxItem | undefined, ctx: KeyMapContext): KeyBinding[] {
  const out: KeyBinding[] = [...NAV];
  const tail = (openRow = false) => {
    if (item) out.push(b('o', 'open', 'o', ctx.popped ? 'show window' : ctx.pane === 'queue' ? 'open session' : 'open', { rowKey: openRow }));
    out.push(b('?', 'help', '?', 'all keys'));
    return out;
  };
  if (!item) return tail();
  // One pane showing the queue: the card is not on screen, so nothing may decide it from here.
  if (ctx.pane === 'queue') {
    out.push(b('Enter', 'openItem', '↵', 'open', { listboxOnly: true }));
    return tail();
  }
  switch (item.kind) {
    case 'permission':
      if (ctx.oneKeyApprove !== false) {
        out.push(b('a', 'allow', 'a', 'allow', { decision: true, rowKey: true }));
        if (ctx.alwaysLabel) out.push(b('A', 'alwaysAllow', '⇧A', ctx.alwaysLabel === 'Always allow' ? 'always' : ctx.alwaysLabel.toLowerCase(), { decision: true }));
      }
      out.push(b('d', 'deny', 'd', 'deny', { decision: true, rowKey: true }));
      out.push(b('r', 'focusReply', 'r', 'reply'));
      break;
    case 'plan':
      if (ctx.oneKeyApprove !== false) {
        out.push(b('a', 'approveAuto', 'a', 'approve', { decision: true, rowKey: true }));
        out.push(b('A', 'approveAsk', '⇧A', 'approve, ask', { decision: true }));
      }
      out.push(b('d', 'keepPlanning', 'd', 'keep planning', { decision: true, rowKey: true }));
      out.push(b('r', 'focusReply', 'r', 'feedback'));
      break;
    case 'question': {
      const n = Math.min(ctx.optionCount, MAX_OPTION_KEYS);
      for (let i = 0; i < n; i++) {
        out.push(b(String(i + 1), 'pick', i === 0 ? (n > 1 ? `1–${n}` : '1') : String(i + 1), i === 0 ? 'choose' : '', { rowKey: true, cap: String(i + 1), option: i }));
      }
      out.push(b('Enter', 'submit', '↵', 'send', { decision: true }));
      out.push(b('s', 'skip', 's', 'skip', { decision: true }));
      out.push(b('r', 'focusOther', 'r', 'other answer'));
      break;
    }
    case 'limit':
      out.push(b('1', 'continueOn', '1', ctx.bestAlias ? `continue on ${ctx.bestAlias}` : 'continue elsewhere', { rowKey: true }));
      if (ctx.canResume) out.push(b('2', 'resumeAtReset', '2', ctx.resumeLabel ? `resume at ${ctx.resumeLabel}` : 'resume at reset', { decision: true, rowKey: true }));
      break;
    case 'error':
      // A reply is the way on — unless the account cannot take one (the composer says why): then reconnecting it, or continuing on
      // another account, takes the reply's place rather than pointing the owner at a disabled box.
      if (ctx.accountDisconnected) out.push(b('1', 'reconnect', '1', 'reconnect', { rowKey: true }));
      else if (ctx.accountLimited) out.push(b('1', 'continueOn', '1', ctx.bestAlias ? `continue on ${ctx.bestAlias}` : 'continue elsewhere', { rowKey: true }));
      else out.push(b('r', 'focusReply', 'r', ctx.popped ? 'reply in its window' : 'reply', { rowKey: true }));
      out.push(b('x', 'dismiss', 'x', 'dismiss', { decision: true }));
      return tail(true);
    case 'review':
      out.push(b('c', 'focusCommit', 'c', 'commit', { rowKey: true }));
      out.push(b('r', 'focusReply', 'r', ctx.popped ? 'reply in its window' : 'reply'));
      break;
    case 'scheduled':
      out.push(b('1', 'continueOn', '1', ctx.bestAlias ? `continue on ${ctx.bestAlias} now` : 'continue elsewhere', { rowKey: true }));
      out.push(b('2', 'cancelResume', '2', 'cancel resume', { decision: true, rowKey: true }));
      out.push(b('r', 'focusReply', 'r', ctx.popped ? 'reply in its window' : 'reply'));
      break;
    case 'running':
      out.push(b('r', 'focusReply', 'r', ctx.popped ? 'reply in its window' : 'queues a reply'));
      break;
    case 'idle':
      out.push(b('r', 'focusReply', 'r', ctx.popped ? 'reply in its window' : 'reply'));
      break;
  }
  return tail();
}

export interface KeyLike {
  key: string;
  code: string;
  shiftKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

const NAMED_KEYS = new Set(['Enter', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape']);

/**
 * The key as the map names it, or undefined. The typed character wins when it is a letter, digit or "?" (so AZERTY / Dvorak keys
 * mean what they are labelled); anything else falls back to the physical key (Cyrillic "ф" on KeyA is 'a', AZERTY "&" on Digit1
 * is '1'), like comboMatches in lib/shortcuts. ⇧ + a letter is the capital ('A' = ⇧A); CapsLock without ⇧ stays lower case.
 */
export function normalizeKey(e: KeyLike): string | undefined {
  if (e.metaKey || e.ctrlKey || e.altKey) return undefined;
  const key = e.key ?? '';
  if (/^[a-z]$/i.test(key)) return e.shiftKey ? key.toUpperCase() : key.toLowerCase();
  if (/^[0-9?]$/.test(key)) return key;
  if (NAMED_KEYS.has(key)) return key;
  const letter = /^Key([A-Z])$/.exec(e.code ?? '');
  if (letter) return e.shiftKey ? letter[1]! : letter[1]!.toLowerCase();
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code ?? '');
  if (digit) return digit[1]!;
  return undefined;
}

export function resolveKey(e: KeyLike, bindings: readonly KeyBinding[]): KeyBinding | undefined {
  const key = normalizeKey(e);
  if (key === undefined) return undefined;
  return bindings.find((x) => x.key === key);
}

/** The legend's entries, in order: one per binding with a label. */
export function legendFor(bindings: readonly KeyBinding[]): { glyph: string; label: string; action: InboxAction }[] {
  return bindings.filter((x) => x.legend).map((x) => ({ glyph: x.glyph, label: x.legend, action: x.action }));
}

/** The selected row's key caps ("a d", "1 2 3", "c"). */
export function rowKeysFor(bindings: readonly KeyBinding[]): string[] {
  return bindings.filter((x) => x.rowKey).map((x) => x.cap ?? x.glyph);
}

/** The binding for an action (its glyph goes on the matching button). */
export function glyphFor(bindings: readonly KeyBinding[], action: InboxAction): string | undefined {
  return bindings.find((x) => x.action === action)?.glyph;
}

/** An open menu, popover, dialog or popup list owns the keyboard (tooltips do not). */
export function layerOpen(doc: Document = document): boolean {
  if (doc.querySelector(`[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]:not([${INLINE_LISTBOX_ATTR}])`)) return true;
  for (const w of doc.querySelectorAll('[data-radix-popper-content-wrapper]')) if (!w.querySelector('[role="tooltip"]')) return true;
  return false;
}

/**
 * Should a keydown reach the inbox? Not with a modifier, not while composing, not once something else took it, not under an overlay,
 * never while typing (EDITABLE_SELECTOR, the same one R3 Esc-back uses), and only from the page itself or from inside the inbox —
 * focus in the sidebar keeps its own keys.
 */
export function inboxKeyTarget(
  e: Pick<KeyboardEvent, 'defaultPrevented' | 'isComposing' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>,
  root: Element | null,
  o: { overlayOpen?: boolean; doc?: Document } = {},
): boolean {
  if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return false;
  const doc = o.doc ?? document;
  if (o.overlayOpen || layerOpen(doc)) return false;
  const t = e.target instanceof Element ? e.target : null;
  if (t?.closest(EDITABLE_SELECTOR)) return false;
  if (!t || t === doc.body || t === doc.documentElement) return true;
  return !!root && root.contains(t);
}

/** A focused control ↵ already means something to (a button, link, radio, checkbox, tab or menu item): the inbox leaves it alone. */
export function nativeEnterTarget(t: EventTarget | null): boolean {
  return t instanceof Element && !!t.closest('button, a[href], [role="button"], [role="menuitem"], [role="tab"], [role="radio"], [role="checkbox"]');
}
