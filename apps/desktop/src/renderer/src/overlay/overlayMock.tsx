// The overlay page in a plain browser (dev:web): `overlay.html?state=controlling|paused|viewing|reconnecting|off&theme=light&esc=0&hover=1`
// draws the model main would send for one 1440 × 900-ish display, over a stand-in desktop (a wallpaper, a menu bar, a Dock and placeholder
// windows at the model's frames) so the outlines have something to sit on, and the pill is seen clear of the Dock. `hover=1` draws the
// pill as it is with the pointer on it. Placeholder apps and titles only.

import type { ReactNode } from 'react';
import { stopPillRect } from '@shared/computer';
import { mockAppIcon } from '../mock/computerIcons';
import type { AppChip, OverlayModel, OverlayPhase, OverlayRect, OverlayView } from './overlayModel';

export const MOCK_OVERLAY_STATES: readonly OverlayPhase[] = ['controlling', 'paused', 'viewing', 'reconnecting', 'off'];

const MENU_BAR = 25;
/** The stand-in Dock's height: the work area ends above it, as macOS reports it. */
const DOCK = 70;

const chip = (bundleId: string, name: string): AppChip => ({ bundleId, name, icon: mockAppIcon(bundleId, name) });
const FIGMA = chip('com.figma.desktop', 'Figma');
const PREVIEW = chip('com.apple.Preview', 'Preview');
const CALENDAR = chip('com.apple.iCal', 'Calendar');

export interface MockWindow { app: string; title: string; frame: OverlayRect; tint: string; front?: boolean; z?: number }

/** The model and the stand-in windows for one state, sized to the page. */
export function mockOverlay(state: OverlayPhase, width: number, height: number, theme: 'dark' | 'light', esc = true): { view: OverlayView; windows: MockWindow[] } {
  const bounds = { x: 0, y: 0, w: width, h: height };
  const workArea = { x: 0, y: MENU_BAR, w: width, h: height - MENU_BAR - DOCK };
  const stopBar = stopPillRect(workArea, esc);
  const scale = Math.min(1, width / 1440);
  const r = (x: number, y: number, w: number, h: number): OverlayRect => ({ x: Math.round(x * scale), y, w: Math.round(w * scale), h });

  const viewing = state === 'viewing';
  const preview = viewing ? r(110, 110, 640, 660) : r(40, 104, 520, 600);
  const figma = viewing ? r(560, 110, 840, 660) : r(392, 104, 1000, 630);
  const windows: MockWindow[] = [
    { app: 'Preview', title: 'berth-schedule-q4.pdf', frame: preview, tint: '#3b82f6', front: viewing },
    { app: 'Figma', title: 'Harbor — Booking flow', frame: figma, tint: '#8c7ae6', front: state === 'controlling' || state === 'reconnecting' },
  ];
  if (viewing) windows.reverse();
  if (state === 'paused') windows.push({ app: 'Notes', title: 'Harbour office call', frame: r(180, 250, 700, 400), tint: '#e0b030', front: true, z: 4 });

  const model: OverlayModel = {
    phase: state,
    sessionTitle: 'Import from calendar',
    accountAlias: 'claude',
    action: viewing ? 'Taking a screenshot of Preview' : 'Clicking “Continue” in Figma',
    pausedFront: state === 'paused' ? 'Notes' : undefined,
    held: state === 'paused' ? { at: { x: figma.x + figma.w - 300, y: figma.y + figma.h - 70 }, label: 'Held: click “Continue”' } : undefined,
    scope: viewing ? { click: [], type: [], see: [PREVIEW, CALENDAR] } : { click: [FIGMA], type: [], see: [PREVIEW, CALENDAR] },
    windows: viewing
      ? [{ frame: preview, level: 'see', app: 'Preview' }]
      : [{ frame: preview, level: 'see', app: 'Preview' }, { frame: figma, level: 'click', app: 'Figma' }],
    barDisplayId: 1,
    stopBar,
    esc,
  };
  return { view: { model, display: { id: 1, bounds, workArea }, theme }, windows };
}

/** The stand-in desktop under the overlay: wallpaper, menu bar, and plain windows (a title bar and a few grey lines). */
export function MockDesktop({ windows, front, children }: { windows: MockWindow[]; front: string; children?: ReactNode }) {
  return (
    <div className="fixed inset-0 overflow-hidden" aria-hidden>
      <div className="absolute inset-0" style={{ background: 'radial-gradient(900px 600px at 80% 0%, #3a3242 0%, transparent 60%), radial-gradient(800px 600px at 0% 100%, #1f3440 0%, transparent 65%), #15171c' }} />
      <div className="absolute inset-x-0 top-0 flex items-center gap-5 bg-[rgb(20_22_26/0.72)] px-4 text-[13px] text-[#e8e8ea] backdrop-blur" style={{ height: MENU_BAR }}>
        <b>{front}</b>
        {['File', 'Edit', 'View', 'Window', 'Help'].map((m) => <span key={m}>{m}</span>)}
        <span className="flex-1" />
        <span>Fri 26 Sep 10:42</span>
      </div>
      <div className="absolute bottom-1.5 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-[18px] bg-[rgb(40_42_48/0.6)] px-2.5 backdrop-blur" style={{ height: DOCK - 12 }}>
        {['#3b82f6', '#8c7ae6', '#e0b030', '#28c840', '#e5534b', '#8a8f98'].map((c) => (
          <span key={c} className="size-11 rounded-[11px]" style={{ background: c, opacity: 0.85 }} />
        ))}
      </div>
      {windows.map((w) => (
        <div
          key={w.app}
          className="absolute overflow-hidden rounded-[10px] bg-[#1e1f23] shadow-[0_20px_50px_rgb(0_0_0/0.45)]"
          style={{ left: w.frame.x, top: w.frame.y, width: w.frame.w, height: w.frame.h, zIndex: w.z ?? (w.front ? 3 : 2) }}
        >
          <div className="flex h-9 items-center gap-2 border-b border-[#2c2e33] bg-[#26272c] px-3 text-[12.5px] text-[#e3e3e2]">
            <i className="size-3 rounded-full bg-[#ff5f57]" />
            <i className="size-3 rounded-full bg-[#febc2e]" />
            <i className="size-3 rounded-full bg-[#28c840]" />
            <span className="ml-2 inline-block size-3.5 rounded-[4px]" style={{ background: w.tint }} />
            <span className="font-medium">{w.title}</span>
          </div>
          <div className="flex flex-col gap-3 p-6">
            {[70, 90, 55, 80, 60, 85, 40].map((pct, i) => (
              <span key={i} className="h-2.5 rounded bg-[#2e3036]" style={{ width: `${pct}%` }} />
            ))}
          </div>
        </div>
      ))}
      {children}
    </div>
  );
}
