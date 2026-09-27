// The overlay renderer entry (overlay.html; plan §6.1). Inside main's overlay windows it draws whatever `window.muxOverlay` sends; in a
// plain browser (dev:web) it draws the mock for `?state=` over a stand-in desktop.

import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/globals.css';
import './overlay.css';
import { OverlayPage } from './OverlayPage';
import { MOCK_OVERLAY_STATES, MockDesktop, mockOverlay } from './overlayMock';
import type { OverlayPhase, OverlayView } from './overlayModel';

function applyTheme(theme: 'dark' | 'light') {
  document.documentElement.dataset.theme = theme;
}

function LiveOverlay() {
  const [view, setView] = useState<OverlayView>();
  useEffect(() => window.muxOverlay!.onModel((v) => {
    applyTheme(v.theme);
    setView(v);
  }), []);
  if (!view) return null;
  return <OverlayPage view={view} onStop={() => void window.muxOverlay!.stop()} onPointer={(over) => window.muxOverlay!.pointer(over)} />;
}

function MockOverlay() {
  const params = new URLSearchParams(window.location.search || window.location.hash.replace(/^#[^?]*/, ''));
  const raw = params.get('state') ?? 'controlling';
  const state: OverlayPhase = (MOCK_OVERLAY_STATES as readonly string[]).includes(raw) ? (raw as OverlayPhase) : 'controlling';
  const theme = params.get('theme') === 'light' ? 'light' : 'dark';
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const onResize = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => applyTheme(theme), [theme]);
  // Phase B is view only, and double Esc needs the helper's keyboard watch (Accessibility), so a viewing session normally has no Esc
  // stop: `?esc=1` / `?esc=0` override either way.
  const esc = params.has('esc') ? params.get('esc') !== '0' : state !== 'viewing';
  const { view, windows } = mockOverlay(state, size.w, size.h, theme, esc);
  // `?hover=1`: the pill as it is with the pointer on it (what Claude is doing now).
  const hover = params.get('hover') === '1';
  const front = state === 'paused' ? 'Notes' : state === 'viewing' ? 'Preview' : 'Figma';
  return (
    <>
      <MockDesktop windows={windows} front={front} />
      <OverlayPage view={view} onStop={() => console.info('[overlay mock] stop')} onPointer={() => {}} hover={hover} />
    </>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');
createRoot(root).render(<StrictMode>{window.muxOverlay ? <LiveOverlay /> : <MockOverlay />}</StrictMode>);
