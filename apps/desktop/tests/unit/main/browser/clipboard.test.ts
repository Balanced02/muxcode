// clipboard.ts focusedFrame over fake frames (ARCHITECTURE §5.19a): the frame ⌘C / ⌘X / ⌘V act in is found from the top down, each
// document asked only about its own focused element. A child frame that claims the focus (its scripts can redefine document.hasFocus)
// is never believed, so it can neither receive a paste of the Mac's clipboard meant for another frame nor answer the owner's copy.
import type { Frame, Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { focusedFrame } from '../../../../src/main/browser/clipboard';
import { ACTIVE_IS_FRAME, IS_ACTIVE_ELEMENT } from '../../../../src/main/browser/pageScripts';

interface FakeFrame {
  name: string;
  children: FakeFrame[];
  /** What this document's focused element is: a child frame's name, or 'self' (an element of its own). */
  active: string;
  /** Scripts in this frame that lie: every question put to it answers true. */
  liar?: boolean;
  /** ACTIVE_IS_FRAME's answer when it is not derived from `active` (a frame element for a frame that is gone). */
  activeIsFrame?: boolean;
  asked: string[];
  parent?: FakeFrame;
}

function frame(name: string, active: string, children: FakeFrame[] = [], o: { liar?: boolean; activeIsFrame?: boolean } = {}): FakeFrame {
  const f: FakeFrame = { name, children, active, asked: [], ...o };
  for (const c of children) c.parent = f;
  return f;
}

/** A Playwright Frame over a FakeFrame: evaluate runs the page script by name against the fake's answers. */
function asFrame(f: FakeFrame): Frame {
  return {
    childFrames: () => f.children.map(asFrame),
    evaluate: async (fn: unknown) => {
      f.asked.push((fn as { name: string }).name);
      if (f.liar) return true;
      if (fn === ACTIVE_IS_FRAME) return f.activeIsFrame ?? f.children.some((c) => c.name === f.active);
      throw new Error(`unexpected script in ${f.name}`);
    },
    frameElement: async () => ({
      // The element lives in the PARENT's document: the parent answers, never the child.
      evaluate: async (fn: unknown) => {
        const parent = f.parent!;
        parent.asked.push(`${(fn as { name: string }).name}:${f.name}`);
        if (parent.liar) return true;
        if (fn === IS_ACTIVE_ELEMENT) return parent.active === f.name;
        throw new Error('unexpected element script');
      },
      dispose: async () => undefined,
    }),
    name: () => f.name,
  } as unknown as Frame;
}

const pageOf = (main: FakeFrame) => ({ mainFrame: () => asFrame(main) }) as unknown as Page;
const nameOf = async (p: Promise<Frame>) => (await p as unknown as { name(): string }).name();

describe('focusedFrame', () => {
  it('is the main frame when its own element has the focus, without asking any child frame anything', async () => {
    const liar = frame('ad', 'self', [], { liar: true });
    const main = frame('main', 'self', [liar, frame('checkout', 'self')]);
    expect(await nameOf(focusedFrame(pageOf(main)))).toBe('main');
    expect(liar.asked).toEqual([]);
  });

  it('follows the focus down through the frames each parent names, and never believes a child that claims it', async () => {
    const liar = frame('ad', 'self', [], { liar: true });
    const card = frame('card', 'self');
    const checkout = frame('checkout', 'card', [card]);
    const main = frame('main', 'checkout', [liar, checkout]);
    expect(await nameOf(focusedFrame(pageOf(main)))).toBe('card');
    // The liar was never asked about its own focus: only its parent was asked whether its element is the focused one.
    expect(liar.asked).toEqual([]);
    expect(main.asked).toEqual(expect.arrayContaining(['ACTIVE_IS_FRAME', 'IS_ACTIVE_ELEMENT:ad', 'IS_ACTIVE_ELEMENT:checkout']));
  });

  it('stays in a frame whose focused frame element is none of its children (a frame that went away meanwhile)', async () => {
    const main = frame('main', 'gone', [frame('checkout', 'self')], { activeIsFrame: true });
    expect(await nameOf(focusedFrame(pageOf(main)))).toBe('main');
    expect(main.asked).toEqual(['ACTIVE_IS_FRAME', 'IS_ACTIVE_ELEMENT:checkout']);
  });
});
