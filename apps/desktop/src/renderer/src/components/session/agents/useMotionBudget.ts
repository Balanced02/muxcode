// How much the Agents views may move right now (DESIGN §7 motion; §6.1 "Agents view styles"):
//   'hidden'  — the window is not visible: nothing animates, and the Office stops its 1 Hz repaint too;
//   'still'   — the user asked for reduced motion: camera cuts instead of glides, clips held at frame 0, no transform easing;
//   'animate' — everything else, still capped (the Office never renders at display rate; the Graph eases pans over 160 ms).
// Shared by the Graph (pan/zoom easing) and the Office (frameloop, clips, camera).

import { useEffect, useState } from 'react';

export type MotionBudget = 'hidden' | 'still' | 'animate';

const QUERY = '(prefers-reduced-motion: reduce)';

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(QUERY).matches;
}

function hidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

export function motionBudget(): MotionBudget {
  if (hidden()) return 'hidden';
  return reducedMotion() ? 'still' : 'animate';
}

export function useMotionBudget(): MotionBudget {
  const [budget, setBudget] = useState<MotionBudget>(motionBudget);
  useEffect(() => {
    const update = () => setBudget(motionBudget());
    update();
    const mq = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(QUERY) : undefined;
    mq?.addEventListener?.('change', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      mq?.removeEventListener?.('change', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);
  return budget;
}
