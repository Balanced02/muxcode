// The small scripts the in-app browser runs in a page (ARCHITECTURE §5.19a). Two kinds:
//
// - ISOLATED world ('muxcode-viewer', TabDriver): what the viewer needs to know about the page — the cursor under the pointer, a <select>
//   under a click or with the focus, a tab's icon links — without the page's own scripts seeing it or being able to fake it. Sent as
//   function sources to Runtime.callFunctionOn.
// - MAIN world (clipboard.ts, through Playwright's frame.evaluate): the synthetic clipboard events, on purpose there — a page's own
//   copy / cut / paste handlers live in the main world and must receive them.
//
// Nothing here calls window.focus(): the only focus() is on the <select> element being answered in MuxCode (marked below), which moves
// focus inside the page and never raises a window (§5.19, TF 5.14).

/** Descends through open shadow roots to the innermost element at a point, or the deepest active element. Inlined into each script. */
const DEEP_AT = `
  const deepAt = (x, y) => {
    let el = document.elementFromPoint(x, y);
    for (let i = 0; el && el.shadowRoot && i < 32; i += 1) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };`;
const DEEP_ACTIVE = `
  const deepActive = () => {
    let el = document.activeElement;
    for (let i = 0; el && el.shadowRoot && el.shadowRoot.activeElement && i < 32; i += 1) el = el.shadowRoot.activeElement;
    return el;
  };`;
const SINGLE_SELECT = `
  const singleSelect = (el) => {
    const sel = el && el.closest ? el.closest('select') : null;
    if (!sel || sel.multiple || sel.size > 1 || sel.disabled || sel.matches(':disabled')) return null;
    return sel;
  };`;

/**
 * (x, y) → a CSS cursor keyword for the element under the point (TF 5.14: an isolated-world probe takes ~0.3 ms). An explicit cursor
 * wins (a url(…) list keeps its last keyword, the fallback); otherwise a link is a pointer, an editable field or text that can be
 * selected is text, anything else the arrow. Main maps the answer through BROWSER_CURSORS.
 */
export const CURSOR_PROBE = `(x, y) => {${DEEP_AT}
  const el = deepAt(x, y);
  if (!el || el.tagName === 'IFRAME' || el.tagName === 'FRAME') return 'default';
  const style = getComputedStyle(el);
  const parts = String(style.cursor || 'auto').split(',');
  const cursor = parts[parts.length - 1].trim();
  if (cursor && cursor !== 'auto') return cursor;
  if (el.closest('a[href]')) return 'pointer';
  const textInput = el.tagName === 'INPUT' && !el.disabled
    && /^(text|search|email|url|tel|password|number|date|datetime-local|month|time|week|)$/i.test(el.getAttribute('type') || '');
  if (el.isContentEditable || (el.tagName === 'TEXTAREA' && !el.disabled) || textInput) return 'text';
  const range = document.caretRangeFromPoint ? document.caretRangeFromPoint(x, y) : null;
  const node = range && range.startContainer;
  if (node && node.nodeType === 3 && node.textContent.trim()) {
    const whole = document.createRange();
    whole.selectNodeContents(node);
    for (const r of whole.getClientRects()) {
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        const parent = node.parentElement ? getComputedStyle(node.parentElement) : style;
        return (parent.userSelect || parent.webkitUserSelect) === 'none' ? 'default' : 'text';
      }
    }
  }
  return 'default';
}`;

/** (x, y) → the single-choice <select> under the point (its popup never reaches the screencast, TF 5.14), or null. */
export const SELECT_PROBE = `(x, y) => {${DEEP_AT}${SINGLE_SELECT}
  return singleSelect(deepAt(x, y));
}`;

/** () → the focused single-choice <select> (Space, Enter, ↑/↓ or ⌥↓ would open its popup), or null. */
export const FOCUSED_SELECT_PROBE = `() => {${DEEP_ACTIVE}${SINGLE_SELECT}
  const el = deepActive();
  return el && el.tagName === 'SELECT' ? singleSelect(el) : null;
}`;

export const SELECT_OPTIONS_MAX = 500;
export const SELECT_LABEL_MAX = 200;

/**
 * (this = the <select>) → its box in viewport CSS px, its options and the selected one; and focuses it, as a click on it would have.
 * The focus() is an ELEMENT's, inside the page: it never raises a window.
 */
export const SELECT_DESCRIBE = `function () {
  const r = this.getBoundingClientRect();
  const options = [];
  for (const opt of Array.from(this.options).slice(0, ${SELECT_OPTIONS_MAX})) {
    const group = opt.parentElement && opt.parentElement.tagName === 'OPTGROUP' ? opt.parentElement : null;
    const label = String(opt.label || opt.text || '').replace(/\\s+/g, ' ').trim().slice(0, ${SELECT_LABEL_MAX});
    const entry = { label, value: String(opt.value).slice(0, ${SELECT_LABEL_MAX}), disabled: !!(opt.disabled || (group && group.disabled)) };
    if (group) entry.group = String(group.label || '').slice(0, ${SELECT_LABEL_MAX});
    options.push(entry);
  }
  this.focus({ preventScroll: true }); // muxcode-allow-focus: the <select> element, never a window
  return { x: r.left, y: r.top, width: r.width, height: r.height, options, selectedIndex: this.selectedIndex };
}`;

/** (this = the <select>, index) → picks the option like the native popup would: input and change, only when it changed. */
export const SELECT_APPLY = `function (index) {
  const opt = this.options[index];
  if (!opt || opt.disabled || (opt.parentElement && opt.parentElement.tagName === 'OPTGROUP' && opt.parentElement.disabled)) return false;
  if (this.selectedIndex === index) return true;
  this.selectedIndex = index;
  this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}`;

/** () → the page's icon links (<link rel~=icon>), at most 20, with their sizes and types, for favicons.ts pickIcon. */
export const FAVICON_LINKS = `() => {
  const out = [];
  for (const l of Array.from(document.querySelectorAll('link[rel][href]'))) {
    if (!/(^|\\s)icon(\\s|$)/i.test(l.getAttribute('rel') || '')) continue;
    out.push({ href: l.href, sizes: l.getAttribute('sizes') || '', type: l.getAttribute('type') || '' });
    if (out.length >= 20) break;
  }
  return out;
}`;

/** () → the page's device pixel ratio (a visible window renders at its display's scale). */
export const DEVICE_PIXEL_RATIO = `() => window.devicePixelRatio`;

/**
 * () → document.visibilityState: 'hidden' for a visible window's background tab (TF 5.14). Asked in the isolated world, whose own view of
 * `document` a page's scripts cannot redefine.
 */
export const VISIBILITY_STATE = `() => document.visibilityState`;

// ---- main world, through Playwright's frame.evaluate (clipboard.ts) ------------------------------------------------------------------
//
// These run ONLY in the page: Playwright serializes them with toString(). The main process has no DOM, so the page's globals are declared
// here for the type checker alone, scoped to this module.
/* eslint-disable @typescript-eslint/no-explicit-any */
declare const document: any;
declare const DataTransfer: any;
declare const ClipboardEvent: any;
declare const HTMLTextAreaElement: any;
declare const HTMLInputElement: any;
declare const HTMLElement: any;
type Element = any;

/**
 * Whether this document's focused element (through open shadow roots) is a frame element: the focus is inside a child frame
 * (clipboard.ts focusedFrame walks down from the top, so a frame is only ever asked about its own focus, never whether it has it).
 */
export function ACTIVE_IS_FRAME(): boolean {
  let active: Element | null = document.activeElement;
  for (let i = 0; active && active.shadowRoot && active.shadowRoot.activeElement && i < 32; i += 1) active = active.shadowRoot.activeElement;
  const tag = active?.tagName ?? '';
  return tag === 'IFRAME' || tag === 'FRAME';
}

/** (el = a child frame's element in this document) → whether it is this document's focused element (through open shadow roots). */
export function IS_ACTIVE_ELEMENT(el: Element): boolean {
  let active: Element | null = document.activeElement;
  for (let i = 0; active && active.shadowRoot && active.shadowRoot.activeElement && i < 32; i += 1) active = active.shadowRoot.activeElement;
  return active === el;
}

/** The most text or HTML a copy carries to the Mac's clipboard. */
export const CLIPBOARD_MAX_CHARS = 2_000_000;

export interface CopyResult { text: string; html: string; editable: boolean; prevented: boolean }

/**
 * ⌘C / ⌘X in the page: a synthetic copy / cut event carrying MuxCode's own DataTransfer (TF 5.14 [E]: Chrome 153 hands the page that
 * DataTransfer and keeps what its handler sets). A page that takes the event over (preventDefault) decides what is copied; otherwise the
 * selection is: a text field's selected text (never a password field's), or the document selection with its HTML.
 */
export function COPY_EVENT(arg: { kind: 'copy' | 'cut'; max: number }): CopyResult {
  // No inner functions: bundlers that keep names wrap them in a helper the page does not have.
  let active: Element | null = document.activeElement;
  for (let i = 0; active && active.shadowRoot && active.shadowRoot.activeElement && i < 32; i += 1) active = active.shadowRoot.activeElement;
  // Where Chrome dispatches a copy / cut: a focused text field, else the element holding the start of the selection, else the body.
  const range = document.getSelection() && document.getSelection().rangeCount ? document.getSelection().getRangeAt(0) : null;
  const start = range ? (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement) : null;
  const field = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement;
  const target = (field ? active : start) ?? active ?? document.body ?? document.documentElement;
  const dt = new DataTransfer();
  const event = new ClipboardEvent(arg.kind, { clipboardData: dt, bubbles: true, cancelable: true, composed: true });
  const notPrevented = target.dispatchEvent(event);
  if (!notPrevented) {
    return { text: String(dt.getData('text/plain')).slice(0, arg.max), html: String(dt.getData('text/html')).slice(0, arg.max), editable: false, prevented: true };
  }
  if (active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement) {
    if (active instanceof HTMLInputElement && active.type === 'password') return { text: '', html: '', editable: false, prevented: false };
    let start: number | null = null;
    let end: number | null = null;
    try {
      start = active.selectionStart;
      end = active.selectionEnd;
    } catch {
      // an input type without a text selection
    }
    if (start === null || end === null || end <= start) return { text: '', html: '', editable: false, prevented: false };
    return { text: String(active.value).slice(start, end).slice(0, arg.max), html: '', editable: !active.readOnly && !active.disabled, prevented: false };
  }
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return { text: '', html: '', editable: false, prevented: false };
  const holder = document.createElement('div');
  for (let i = 0; i < sel.rangeCount; i += 1) holder.appendChild(sel.getRangeAt(i).cloneContents());
  const editable = !!(active instanceof HTMLElement && active.isContentEditable);
  return { text: String(sel.toString()).slice(0, arg.max), html: String(holder.innerHTML).slice(0, arg.max), editable, prevented: false };
}

/**
 * ⌘V in the page: a synthetic paste event whose DataTransfer holds the Mac's clipboard. Returns whether the page took it over
 * (preventDefault); when it did not, clipboard.ts inserts the text with Input.insertText, which types it like the keyboard would.
 */
export function PASTE_EVENT(arg: { text: string; html: string }): boolean {
  let active: Element | null = document.activeElement;
  for (let i = 0; active && active.shadowRoot && active.shadowRoot.activeElement && i < 32; i += 1) active = active.shadowRoot.activeElement;
  // Where Chrome dispatches a paste: a focused text field, else the element at the caret, else the body.
  const range = document.getSelection() && document.getSelection().rangeCount ? document.getSelection().getRangeAt(0) : null;
  const start = range ? (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement) : null;
  const field = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement;
  const target = (field ? active : start) ?? active ?? document.body ?? document.documentElement;
  const dt = new DataTransfer();
  dt.setData('text/plain', arg.text);
  if (arg.html) dt.setData('text/html', arg.html);
  const event = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true, composed: true });
  return !target.dispatchEvent(event);
}
