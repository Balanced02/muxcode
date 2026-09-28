// @vitest-environment jsdom
// The overlay page main loads into one transparent window per display (plan §6.1, Direction B b-hud*): the border, a small tab under the
// menu bar, light window outlines by level, the held target, and the Stop pill only on the pill's display — in each phase. The owner asked
// for it "so much smaller" (2026-09-27): the border is the signal, the pill is ✱ and Stop in the corner and says what Claude is doing only
// with the pointer on it, growing to the left so it stays under the pointer. Viewing never says "controlling"; double Esc is offered only
// when main says it is armed. And overlay.html's CSP: its own page, stricter than the app's.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STOP_PILL, stopPillRect, type OverlayModel, type OverlayView } from '@shared/computer';
import { HELD_LABEL, HELD_RING, OverlayPage, pillWhat } from '../../../../src/renderer/src/overlay/OverlayPage';
import { mockOverlay } from '../../../../src/renderer/src/overlay/overlayMock';

afterEach(cleanup);

const MAIN = { id: 1, bounds: { x: 0, y: 0, w: 1440, h: 900 }, workArea: { x: 0, y: 25, w: 1440, h: 875 } };
const SECOND = { id: 2, bounds: { x: 1440, y: 0, w: 1920, h: 1080 }, workArea: { x: 1440, y: 38, w: 1920, h: 1042 } };
const chip = (bundleId: string, name: string) => ({ bundleId, name });
const PILL = stopPillRect(MAIN.workArea, true);   // 1440 - 16 - 176 = 1248, 900 - 16 - 32 = 852

function model(over: Partial<OverlayModel>): OverlayModel {
  return {
    phase: 'controlling', sessionTitle: 'Import from calendar', accountAlias: 'claude', action: 'Clicking “Continue” in Figma',
    scope: { click: [chip('com.figma.Desktop', 'Figma')], type: [], see: [chip('com.apple.Preview', 'Preview'), chip('com.apple.iCal', 'Calendar')] },
    windows: [
      { frame: { x: 40, y: 104, w: 520, h: 600 }, level: 'see', app: 'Preview' },
      { frame: { x: 392, y: 104, w: 1000, h: 630 }, level: 'click', app: 'Figma' },
      { frame: { x: 1600, y: 200, w: 800, h: 500 }, level: 'see', app: 'Calendar' },
    ],
    barDisplayId: 1, stopBar: PILL, esc: true,
    ...over,
  };
}
const view = (m: OverlayModel, display = MAIN): OverlayView => ({ model: m, display, theme: 'dark' });
function page(v: OverlayView, hover?: boolean) {
  const onStop = vi.fn();
  const onPointer = vi.fn();
  render(<OverlayPage view={v} onStop={onStop} onPointer={onPointer} hover={hover} />);
  return { onStop, onPointer };
}

describe('the overlay page', () => {
  it('controlling: a solid border, a small one-line tab, light outlines by level, and the pill: ✱ and Stop with the esc keys', () => {
    const { onStop } = page(view(model({})));
    expect(screen.getByTestId('overlay-root').getAttribute('data-phase')).toBe('controlling');
    // The border is the signal, unchanged.
    expect(screen.getByTestId('overlay-border').style.border).toContain('6px solid');
    const tab = screen.getByTestId('overlay-tab');
    // One quiet line: no key chip, no uppercase, 22 tall (it was 30, uppercase, with "esc twice stops").
    expect(tab.textContent).toBe('Claude is controlling your Mac');
    expect(tab.className).toContain('h-[22px]');
    expect(tab.className).not.toContain('uppercase');
    expect(tab.className).toContain('text-[11px]');
    expect(tab.style.top).toBe('25px');
    const outlines = screen.getAllByTestId('overlay-outline');
    expect(outlines.map((o) => [o.getAttribute('data-app'), o.getAttribute('data-level')])).toEqual([['Preview', 'see'], ['Figma', 'click']]);
    // Lighter than before (2.5 px solid / 2 px dashed): 2 px solid and 1.5 px dashed.
    expect(outlines[1]!.style.border).toContain('2px solid');
    expect(outlines[0]!.style.border).toContain('1.5px dashed');
    expect(document.body.textContent).toContain('Claude can click here');
    expect(document.body.textContent).toContain('Claude can see this');
    // The pill: placed at main's rect, and nothing but ✱ and Stop until the pointer is on it.
    const bar = screen.getByTestId('overlay-stop-bar');
    expect([bar.style.left, bar.style.top, bar.style.width, bar.style.height]).toEqual(['1248px', '852px', '176px', '32px']);
    const stop = screen.getByTestId('overlay-stop');
    expect(stop.getAttribute('aria-label')).toBe('Stop Claude (Esc twice)');
    expect(stop.textContent).toBe('Stopesc esc');
    expect(stop.getAttribute('data-open')).toBe('false');
    expect(stop.style.maxWidth).toBe('176px');
    // Anchored at the rect's bottom-right corner: it grows to the left and up, never right or down.
    expect(stop.className).toContain('right-0');
    expect(stop.className).toContain('bottom-0');
    expect(document.body.textContent).not.toContain('Import from calendar');
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('the pointer on the pill: the page says so to main, the pill opens to say what Claude is doing, and closes when it leaves', () => {
    const { onPointer, onStop } = page(view(model({})));
    const stop = screen.getByTestId('overlay-stop');
    fireEvent.mouseEnter(stop);
    expect(onPointer).toHaveBeenLastCalledWith(true);
    expect(stop.getAttribute('data-open')).toBe('true');
    expect(screen.getByTestId('overlay-stop-what').textContent).toBe('Clicking “Continue” in Figma');
    expect(screen.getByTestId('overlay-stop-session').textContent).toBe('Import from calendar');
    // Still small, and still the same button: its bottom-right anchor is unchanged, so it is still under the pointer.
    expect(stop.style.maxWidth).toBe(`${STOP_PILL.maxW}px`);
    expect(stop.style.maxHeight).toBe(`${STOP_PILL.maxH}px`);
    expect(stop.className).toContain('right-0');
    expect(stop.className).toContain('bottom-0');
    expect(screen.getByTestId('overlay-stop')).toBe(stop);
    // Every bit of it is Stop.
    fireEvent.click(screen.getByTestId('overlay-stop-what'));
    expect(onStop).toHaveBeenCalledTimes(1);
    fireEvent.mouseLeave(stop);
    expect(onPointer).toHaveBeenLastCalledWith(false);
    expect(stop.getAttribute('data-open')).toBe('false');
    expect(screen.queryByTestId('overlay-stop-what')).toBeNull();
    // Only the pill reports the pointer: the tab, the border and the outlines are click-through and say nothing.
    onPointer.mockClear();
    for (const id of ['overlay-tab', 'overlay-border']) fireEvent.mouseEnter(screen.getByTestId(id));
    fireEvent.mouseEnter(screen.getAllByTestId('overlay-outline')[0]!);
    expect(onPointer).not.toHaveBeenCalled();
  });

  it('only the pill takes the pointer: the page itself passes every click through', () => {
    page(view(model({})));
    expect(screen.getByTestId('overlay-root').className).toContain('pointer-events-none');
    const takers = [...document.querySelectorAll<HTMLElement>('[class*="pointer-events-auto"]')];
    expect(takers.map((el) => el.getAttribute('data-testid'))).toEqual(['overlay-stop']);
  });

  it('viewing: a dashed border and a neutral tab that says screenshots only — never "controlling", in the pill either', () => {
    page(view(model({
      phase: 'viewing', action: 'Taking a screenshot of Preview', scope: { click: [], type: [], see: [chip('com.apple.Preview', 'Preview'), chip('com.apple.iCal', 'Calendar')] },
      windows: [{ frame: { x: 110, y: 110, w: 640, h: 660 }, level: 'see', app: 'Preview' }], esc: false,
      stopBar: stopPillRect(MAIN.workArea, false),
    })), true);
    expect(screen.getByTestId('overlay-border').style.border).toContain('3px dashed');
    expect(screen.getByTestId('overlay-tab').textContent).toBe('Claude can see\u00a0Preview and Calendar\u00a0— screenshots only');
    expect(screen.getByTestId('overlay-tab-apps').className).toContain('truncate');
    expect(document.body.textContent).toContain('Claude can see this · screenshots only');
    expect(screen.getByTestId('overlay-stop-what').textContent).toBe('Viewing Preview and Calendar');
    expect(document.body.textContent).not.toMatch(/controlling/i);
    // Without the keyboard watch there is no double Esc to offer, and the pill is narrower.
    const stop = screen.getByTestId('overlay-stop');
    expect(stop.textContent).not.toContain('esc');
    expect(stop.getAttribute('aria-label')).toBe('Stop Claude');
    expect(screen.getByTestId('overlay-stop-bar').style.width).toBe(`${STOP_PILL.w}px`);
  });

  it('paused: amber, the app the owner is using, and the held target', () => {
    page(view(model({ phase: 'paused', pausedFront: 'Notes', held: { at: { x: 1092, y: 664 }, label: 'Held: click “Continue”' } })), true);
    expect(screen.getByTestId('overlay-root').getAttribute('style')).toContain('--mux-warning');
    expect(screen.getByTestId('overlay-tab').textContent).toBe('Paused — you’re using the Mac');
    expect(screen.getByTestId('overlay-stop-what').textContent).toBe('Paused: you’re using Notes');
    expect(screen.getByTestId('overlay-held').textContent).toBe('Held: click “Continue”');
  });

  it('paused, compact: the held target is a ring of at most 24 px at the exact point, its label one line of at most 24 px beside it, all click-through', () => {
    const held = { at: { x: 700, y: 400 }, label: 'Held: click “Continue”' };
    page(view(model({ phase: 'paused', pausedFront: 'Notes', held })));
    const ring = screen.getByTestId('overlay-held-ring');
    expect(HELD_RING).toBeLessThanOrEqual(24);
    expect([ring.style.width, ring.style.height]).toEqual([`${HELD_RING}px`, `${HELD_RING}px`]);
    // Centred on the point.
    expect([ring.style.left, ring.style.top]).toEqual([`${700 - HELD_RING / 2}px`, `${400 - HELD_RING / 2}px`]);
    const label = screen.getByTestId('overlay-held-label');
    expect(HELD_LABEL.h).toBeLessThanOrEqual(24);
    expect(label.style.height).toBe(`${HELD_LABEL.h}px`);
    expect(label.style.maxWidth).toBe(`${HELD_LABEL.maxW}px`);
    // Beside the ring, never over the point: to its right.
    expect(label.style.left).toBe(`${700 + HELD_RING / 2 + HELD_LABEL.gap}px`);
    expect(label.style.right).toBe('');
    expect(label.style.top).toBe(`${400 - HELD_LABEL.h / 2}px`);
    // Nothing on it takes the pointer: the only element that does is still the pill.
    expect(screen.getByTestId('overlay-held').className).toContain('pointer-events-none');
    const takers = [...document.querySelectorAll<HTMLElement>('[class*="pointer-events-auto"]')];
    expect(takers.map((el) => el.getAttribute('data-testid'))).toEqual(['overlay-stop']);
    // The pill's mark is a pause sign while paused (✱ otherwise).
    expect(screen.getByTestId('overlay-stop-mark').getAttribute('data-mark')).toBe('pause');
    expect(screen.getByTestId('overlay-stop-mark').getAttribute('class')).toContain('lucide-pause');
  });

  it('paused near the right edge: the held label goes to the left of the ring, so it stays on the display', () => {
    page(view(model({ phase: 'paused', held: { at: { x: 1400, y: 300 }, label: 'Held: drag' } })));
    const label = screen.getByTestId('overlay-held-label');
    expect(label.style.left).toBe('');
    expect(label.style.right).toBe(`${1440 - (1400 - HELD_RING / 2 - HELD_LABEL.gap)}px`);
  });

  it('a held target on another display is not drawn on this one; the pill’s mark is ✱ when Claude acts', () => {
    page(view(model({ phase: 'paused', held: { at: { x: 1700, y: 300 }, label: 'Held: click' } })));
    expect(screen.queryByTestId('overlay-held')).toBeNull();
    cleanup();
    page(view(model({})));
    expect(screen.getByTestId('overlay-stop-mark').getAttribute('data-mark')).toBe('asterisk');
    expect(screen.getByTestId('overlay-stop-mark').getAttribute('class')).toContain('lucide-asterisk');
  });

  it('reconnecting: amber, and says the helper is coming back', () => {
    page(view(model({ phase: 'reconnecting' })), true);
    expect(screen.getByTestId('overlay-root').getAttribute('style')).toContain('--mux-warning');
    expect(screen.getByTestId('overlay-tab').textContent).toBe('Reconnecting to the helper…');
    expect(screen.getByTestId('overlay-stop-what').textContent).toBe('Reconnecting to the helper…');
  });

  it('the pill’s words: what Claude is doing now, and never "controlling" for a look', () => {
    const m = model({});
    expect(pillWhat(m)).toBe('Clicking “Continue” in Figma');
    expect(pillWhat({ ...m, action: undefined })).toBe('Claude is controlling your Mac');
    expect(pillWhat({ ...m, phase: 'viewing', scope: { ...m.scope, see: [chip('com.apple.Preview', 'Preview')] } })).toBe('Viewing Preview');
    expect(pillWhat({ ...m, phase: 'viewing', scope: { ...m.scope, see: [] } })).toBe('Taking screenshots');
    expect(pillWhat({ ...m, phase: 'paused', pausedFront: undefined })).toBe('Paused: you’re using the Mac');
    for (const see of [[], [chip('a', 'A')], [chip('a', 'A'), chip('b', 'B'), chip('c', 'C')]]) {
      expect(pillWhat({ ...m, phase: 'viewing', action: 'Clicking in Figma', scope: { ...m.scope, see } })).not.toMatch(/click|control/i);
    }
  });

  it('a second display gets its border, tab and its own windows, but not the pill; frames are moved into its coordinates', () => {
    page(view(model({}), SECOND));
    expect(screen.getByTestId('overlay-border')).toBeTruthy();
    expect(screen.getByTestId('overlay-tab').style.top).toBe('38px');
    const outlines = screen.getAllByTestId('overlay-outline');
    expect(outlines.map((o) => o.getAttribute('data-app'))).toEqual(['Calendar']);
    expect(outlines[0]!.style.left).toBe(`${1600 - 1440 - 3}px`);
    expect(screen.queryByTestId('overlay-stop-bar')).toBeNull();
  });

  it('the pill on a second display is drawn in that display’s own coordinates', () => {
    page(view(model({ barDisplayId: 2, stopBar: stopPillRect(SECOND.workArea, true) }), SECOND));
    const bar = screen.getByTestId('overlay-stop-bar');
    expect(bar.style.left).toBe(`${1920 - 16 - STOP_PILL.wEsc}px`);
    expect(bar.style.top).toBe(`${38 + 1042 - 16 - 32}px`);
  });

  it('off: nothing is drawn', () => {
    page(view(model({ phase: 'off' })));
    expect(screen.getByTestId('overlay-root').getAttribute('data-phase')).toBe('off');
    expect(screen.queryByTestId('overlay-border')).toBeNull();
    expect(screen.queryByTestId('overlay-stop-bar')).toBeNull();
  });

  it('the dev:web mock builds a model for every phase, with the pill where main would put it (clear of its Dock)', () => {
    for (const phase of ['controlling', 'paused', 'viewing', 'reconnecting'] as const) {
      for (const esc of [true, false]) {
        const { view: v } = mockOverlay(phase, 1440, 900, 'dark', esc);
        expect(v.model.phase).toBe(phase);
        expect(v.model.barDisplayId).toBe(v.display.id);
        expect(v.model.stopBar).toEqual(stopPillRect(v.display.workArea, esc));
        expect(v.model.stopBar.y + v.model.stopBar.h).toBe(v.display.workArea.y + v.display.workArea.h - 16);
        expect(v.display.workArea.y + v.display.workArea.h).toBeLessThan(900);   // the stand-in Dock is outside the work area
      }
    }
  });
});

describe('overlay.html', () => {
  const html = readFileSync(path.resolve(__dirname, '../../../../src/renderer/overlay.html'), 'utf8');
  const csp = new Map(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)![1]!.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const [name, ...values] = d.split(/\s+/);
    return [name!, values.join(' ')] as const;
  }));

  it('loads the overlay entry, not the app', () => {
    expect(html).toContain('src="/src/overlay/main.tsx"');
    expect(html).not.toContain('/src/main.tsx"');
  });

  it('has a CSP stricter than the app’s: scripts from itself only, pictures only as data:, no connections out', () => {
    expect(csp.get('script-src')).toBe("'self'");
    expect(csp.get('img-src')).toBe("'self' data:");
    expect(csp.get('connect-src')).toBe("'self'");
    expect(csp.get('object-src')).toBe("'none'");
    expect(csp.get('form-action')).toBe("'none'");
    expect(csp.has('worker-src')).toBe(false);
  });
});
