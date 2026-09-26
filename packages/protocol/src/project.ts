// The mobile projection (docs/REMOTE.md §2.4 step 4). Pure TS.
//
// An unprojected `conversations.open` really is megabytes: `MAX_TOOL_RESULT_CHARS` is 200 KB, `MAX_STRUCTURED_CHARS` 64 KB and a
// history page is 300 items (shared/transcript/reducer.ts, window.ts). For the wire a tool result keeps its first 8 KB, a large
// structured result is dropped, thinking keeps its first 8 KB, and a screenshot becomes a `muxblob://` ref instead of a URL only the
// desktop can load — except a `muxcode-computer` screenshot, which is removed outright: the phone never receives a picture of the Mac's
// screen (ARCHITECTURE §5.21).
//
// Only touched items are cloned and the desktop's own items are never mutated: these are the very objects the renderer is rendering
// and SessionManager is holding, so a projection that wrote into them would trim the desktop's transcript too.

import type { ChatItem, ToolResultImage, ToolResultView } from '@shared/chat';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import { isComputerTool } from '@shared/computer';
import { toBlobRef } from './blobs';

/** A tool result's text keeps this much (UTF-16 code units). */
export const WIRE_TOOL_TEXT_CHARS = 8 * 1024;
/** A structured tool result larger than this is dropped rather than trimmed: its shape is what makes it useful, and half a shape is not. */
export const WIRE_STRUCTURED_CHARS = 4 * 1024;
/** Thinking keeps this much. */
export const WIRE_THINKING_CHARS = 8 * 1024;

/** The bytes a projection trimmed off, handed to the host so it can serve them behind a blob ref when the phone asks. */
export interface KeptBytes {
  itemId: string;
  part: 'result.text' | 'result.structured' | 'thinking';
  value: string;
}

export interface ProjectOptions {
  /** Rewrites a tool image `src` to a ref the connection serves; undefined drops the image. Default: `toBlobRef`. */
  imageRef?: (src: string) => string | undefined;
  /** Receives the full bytes of everything trimmed, in the order they were trimmed. */
  keep?: (kept: KeptBytes) => void;
  toolTextChars?: number;
  structuredChars?: number;
  thinkingChars?: number;
}

function projectImages(images: readonly ToolResultImage[], o: ProjectOptions): { images?: ToolResultImage[]; changed: boolean } {
  const ref = o.imageRef ?? toBlobRef;
  let changed = false;
  const out: ToolResultImage[] = [];
  for (const image of images) {
    const rewritten = ref(image.src);
    if (rewritten === undefined) {
      changed = true;                                  // an image this connection cannot serve is dropped, not left unloadable
      continue;
    }
    if (rewritten === image.src) {
      out.push(image);
      continue;
    }
    changed = true;
    out.push({ ...image, src: rewritten });
  }
  return { images: out.length > 0 ? out : undefined, changed: changed || out.length !== images.length };
}

function projectResult(itemId: string, result: ToolResultView, o: ProjectOptions, pixelsOfTheMac = false): ToolResultView | undefined {
  const textCap = o.toolTextChars ?? WIRE_TOOL_TEXT_CHARS;
  const structuredCap = o.structuredChars ?? WIRE_STRUCTURED_CHARS;
  let next: ToolResultView | undefined;
  const edit = (): ToolResultView => (next ??= { ...result });

  if (typeof result.text === 'string' && result.text.length > textCap) {
    o.keep?.({ itemId, part: 'result.text', value: result.text });
    const trimmed = edit();
    trimmed.text = result.text.slice(0, textCap);
    trimmed.truncated = true;
  }
  if (result.structured !== undefined) {
    const json = JSON.stringify(result.structured) ?? '';
    if (json.length > structuredCap) {
      o.keep?.({ itemId, part: 'result.structured', value: json });
      const trimmed = edit();
      delete trimmed.structured;
      trimmed.structuredTruncated = true;
    }
  }
  if (result.images && result.images.length > 0 && pixelsOfTheMac) {
    // A picture of the Mac's screen never goes to a phone, at any capability (ARCHITECTURE §5.21, REMOTE.md §2.4 step 5): dropped
    // before any ref is made, so no `muxblob://` for it is ever registered or served.
    delete edit().images;
  } else if (result.images && result.images.length > 0) {
    const { images, changed } = projectImages(result.images, o);
    if (changed) {
      const trimmed = edit();
      if (images) trimmed.images = images;
      else delete trimmed.images;
    }
  }
  return next;
}

/**
 * The item as the phone should receive it, or the very same object when nothing needed trimming (so a caller can tell what it cloned,
 * and an unchanged transcript costs no allocations).
 */
export function projectItem(item: ChatItem, o: ProjectOptions = {}): ChatItem {
  if (item.kind === 'tool_use') {
    if (!item.result) return item;
    const result = projectResult(item.id, item.result, o, isComputerTool(item.name));
    return result ? { ...item, result } : item;
  }
  if (item.kind === 'thinking') {
    const cap = o.thinkingChars ?? WIRE_THINKING_CHARS;
    if (item.text.length <= cap) return item;
    o.keep?.({ itemId: item.id, part: 'thinking', value: item.text });
    // A thinking item has no `truncated` flag in the contract (shared/chat.ts), so the phone cannot label this one; the full text is
    // in `keep`, and the "show the rest" path is Phase 7's to design.
    return { ...item, text: item.text.slice(0, cap) };
  }
  return item;
}

/** The projected list. The array is new; unchanged items are the same objects. */
export function projectItems(items: readonly ChatItem[], o: ProjectOptions = {}): ChatItem[] {
  return items.map((item) => projectItem(item, o));
}

/**
 * Agent activity as a phone receives it (session.agentActivity, conversations:watchAgents): without what main adds for the desktop's
 * monitors (ARCHITECTURE §5.8f) — a web call's page picture (`snapshot`: a muxcode-image:// URL only the Mac can load, of a page the
 * Mac loaded on its own) and a Read's lines from disk (`content`: file contents never leave the Mac). Everything else is kept. Copies
 * only what it changes; the input is never mutated.
 */
export function projectAgentActivity(agents: readonly AgentActivity[]): AgentActivity[] {
  return agents.map((a) => {
    const preview = a.current?.preview;
    if (!a.current || !preview) return a;
    if (preview.kind === 'web' && 'snapshot' in preview) {
      const { snapshot: _snapshot, ...rest } = preview;
      return { ...a, current: { ...a.current, preview: rest } };
    }
    if (preview.kind === 'read' && 'content' in preview) {
      const { content: _content, ...rest } = preview;
      return { ...a, current: { ...a.current, preview: rest } };
    }
    return a;
  });
}
