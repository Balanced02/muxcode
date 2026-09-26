// @vitest-environment jsdom
// The overlay page main loads into one transparent window per display (plan §6.1, Direction B b-hud*): the border, the tab under the
// menu bar, window outlines by level, the held target, and the Stop bar only on the bar's display — in each phase. Viewing never says
// "controlling"; double Esc is offered only when main says it is armed. And overlay.html's CSP: its own page, stricter than the app's.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OverlayModel, OverlayView } from '@shared/computer';
import { OverlayPage } from '../../../../src/renderer/src/overlay/OverlayPage';
import { mockOverlay } from '../../../../src/renderer/src/overlay/overlayMock';

afterEach(cleanup);

const MAIN = { id: 1, bounds: { x: 0, y: 0, w: 1440, h: 900 }, workArea: { x: 0, y: 25, w: 1440, h: 875 } };
const SECOND = { id: 2, bounds: { x: 1440, y: 0, w: 1920, h: 1080 }, workArea: { x: 1440, y: 38, w: 1920, h: 1042 } };
const chip = (bundleId: string, name: string) => ({ bundleId, name });

function model(over: Partial<OverlayModel>): OverlayModel {
  return {
    phase: 'controlling', sessionTitle: 'Import from calendar', accountAlias: 'claude', action: 'Clicking “Continue” in Figma',
    scope: { click: [chip('com.figma.Desktop', 'Figma')], type: [], see: [chip('com.apple.Preview', 'Preview'), chip('com.apple.iCal', 'Calendar')] },
    windows: [
      { frame: { x: 40, y: 104, w: 520, h: 600 }, level: 'see', app: 'Preview' },
      { frame: { x: 392, y: 104, w: 1000, h: 630 }, level: 'click', app: 'Figma' },
      { frame: { x: 1600, y: 200, w: 800, h: 500 }, level: 'see', app: 'Calendar' },
    ],
    barDisplayId: 1, stopBar: { x: 310, y: 761, w: 820, h: 84 }, esc: true,
    ...over,
  };
}
const view = (m: OverlayModel, display = MAIN): OverlayView => ({ model: m, display, theme: 'dark' });
function page(v: OverlayView) {
  const onStop = vi.fn();
  const onPointer = vi.fn();
  render(<OverlayPage view={v} onStop={onStop} onPointer={onPointer} />);
  return { onStop, onPointer };
}

describe('the overlay page', () => {
  it('controlling: a solid border, the tab under the menu bar with esc twice, outlines by level, the Stop bar', () => {
    const { onStop, onPointer } = page(view(model({})));
    expect(screen.getByTestId('overlay-root').getAttribute('data-phase')).toBe('controlling');
    expect(screen.getByTestId('overlay-border').style.border).toContain('6px solid');
    const tab = screen.getByTestId('overlay-tab');
    expect(tab.textContent).toBe('Claude is controlling your Macesc twice stops');
    expect(tab.style.top).toBe('25px');
    const outlines = screen.getAllByTestId('overlay-outline');
    expect(outlines.map((o) => [o.getAttribute('data-app'), o.getAttribute('data-level')])).toEqual([['Preview', 'see'], ['Figma', 'click']]);
    expect(outlines[1]!.style.border).toContain('solid');
    expect(outlines[0]!.style.border).toContain('dashed');
    expect(document.body.textContent).toContain('Claude can click here');
    expect(document.body.textContent).toContain('Claude can see this');
    const bar = screen.getByTestId('overlay-stop-bar');
    expect(bar.style.left).toBe('310px');
    expect(bar.style.top).toBe('761px');
    expect(bar.textContent).toContain('Claude is controlling your Mac');
    expect(bar.textContent).toContain('Clicking “Continue” in Figma · Import from calendar');
    // (each app's tile shows its initial when main sent no icon)
    expect(bar.textContent).toMatch(/CLICKF?Figma/);
    expect(bar.textContent).toMatch(/VIEWP?Preview·C?Calendar/);
    fireEvent.mouseEnter(bar);
    expect(onPointer).toHaveBeenLastCalledWith(true);
    fireEvent.mouseLeave(bar);
    expect(onPointer).toHaveBeenLastCalledWith(false);
    const stop = screen.getByTestId('overlay-stop');
    expect(stop.getAttribute('aria-label')).toBe('Stop Claude (Esc twice)');
    expect(stop.textContent).toBe('Stopesc esc');
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('viewing: a dashed border and a neutral tab that says screenshots only — never "controlling"', () => {
    page(view(model({
      phase: 'viewing', action: 'Taking a screenshot of Preview', scope: { click: [], type: [], see: [chip('com.apple.Preview', 'Preview'), chip('com.apple.iCal', 'Calendar')] },
      windows: [{ frame: { x: 110, y: 110, w: 640, h: 660 }, level: 'see', app: 'Preview' }], esc: false,
    })));
    expect(screen.getByTestId('overlay-border').style.border).toContain('3px dashed');
    expect(screen.getByTestId('overlay-tab').textContent).toBe('Claude can see Preview and Calendar — screenshots onlystop with the button');
    expect(document.body.textContent).toContain('Claude can see this · screenshots only');
    const bar = screen.getByTestId('overlay-stop-bar');
    expect(bar.textContent).toContain('Claude can see Preview and Calendar');
    expect(bar.textContent).toContain('Taking screenshots · it can’t click or type · Import from calendar');
    expect(bar.textContent).toContain('CLICKnothing');
    expect(document.body.textContent).not.toMatch(/controlling/i);
    // Without the keyboard watch there is no double Esc to offer.
    expect(screen.getByTestId('overlay-stop').textContent).toBe('Stop');
    expect(screen.getByTestId('overlay-stop').getAttribute('aria-label')).toBe('Stop Claude');
  });

  it('paused: amber, the app the owner is using, and the held target', () => {
    page(view(model({ phase: 'paused', pausedFront: 'Notes', held: { at: { x: 1092, y: 664 }, label: 'Held: click “Continue”' } })));
    expect(screen.getByTestId('overlay-root').getAttribute('style')).toContain('--mux-warning');
    expect(screen.getByTestId('overlay-tab').textContent).toBe('Paused — you’re using your Macesc twice stops');
    expect(screen.getByTestId('overlay-stop-bar').textContent).toContain('Paused: you’re using Notes');
    expect(screen.getByTestId('overlay-stop-bar').textContent).toContain('Claude waits until you’ve stopped for 2 seconds, then carries on.');
    expect(screen.getByTestId('overlay-held').textContent).toBe('Held: click “Continue”');
  });

  it('reconnecting: amber, and says the helper is coming back', () => {
    page(view(model({ phase: 'reconnecting' })));
    expect(screen.getByTestId('overlay-tab').textContent).toContain('Reconnecting to the helper…');
    expect(screen.getByTestId('overlay-stop-bar').textContent).toContain('Nothing Claude asked for runs until it’s back');
  });

  it('a second display gets its border, tab and its own windows, but not the Stop bar; frames are moved into its coordinates', () => {
    page(view(model({}), SECOND));
    expect(screen.getByTestId('overlay-border')).toBeTruthy();
    expect(screen.getByTestId('overlay-tab').style.top).toBe('38px');
    const outlines = screen.getAllByTestId('overlay-outline');
    expect(outlines.map((o) => o.getAttribute('data-app'))).toEqual(['Calendar']);
    expect(outlines[0]!.style.left).toBe(`${1600 - 1440 - 3}px`);
    expect(screen.queryByTestId('overlay-stop-bar')).toBeNull();
  });

  it('off: nothing is drawn', () => {
    page(view(model({ phase: 'off' })));
    expect(screen.getByTestId('overlay-root').getAttribute('data-phase')).toBe('off');
    expect(screen.queryByTestId('overlay-border')).toBeNull();
    expect(screen.queryByTestId('overlay-stop-bar')).toBeNull();
  });

  it('the dev:web mock builds a model for every phase', () => {
    for (const phase of ['controlling', 'paused', 'viewing', 'reconnecting'] as const) {
      const { view: v } = mockOverlay(phase, 1440, 900, 'dark');
      expect(v.model.phase).toBe(phase);
      expect(v.model.barDisplayId).toBe(v.display.id);
      expect(v.model.stopBar.y + v.model.stopBar.h).toBe(900 - 30);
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
