// The Night shift's frame budget (DESIGN §7 motion; §6.1 "Agents view styles"). The Canvas always runs `frameloop="demand"`; this asks
// for frames — at most 30 a second — only while the motion budget is 'animate' AND something in the scene is moving (officeRuntime:
// a clip that is not held, a spawn beam's ring, a camera glide, a clip cross-fade). When everything is still the loop stops entirely
// and wakes when something starts moving again, so the Office never renders at display rate and never idles on a timer. Under
// reduced motion or a hidden window it does nothing; data changes, resizes and camera cuts still invalidate on their own. Lazy chunk.

import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import type { MotionBudget } from '../../useMotionBudget';
import type { OfficeRuntime } from './officeRuntime';

export const MAX_FPS = 30;

export function FrameTicker({ runtime, motion }: { runtime: OfficeRuntime; motion: MotionBudget }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    if (motion !== 'animate') return;
    let raf = 0;
    let last = 0;
    let running = false;
    const interval = 1000 / MAX_FPS;
    const loop = (t: number) => {
      if (!runtime.anyMoving()) {
        running = false;
        return;
      }
      raf = requestAnimationFrame(loop);
      // A little slack, so a 60 Hz display lands on every other frame rather than drifting.
      if (t - last < interval - 2) return;
      last = t;
      invalidate();
    };
    const start = () => {
      if (running) return;
      running = true;
      raf = requestAnimationFrame(loop);
    };
    start();
    const off = runtime.onWake(start);
    return () => {
      off();
      cancelAnimationFrame(raf);
      running = false;
    };
  }, [motion, runtime, invalidate]);
  return null;
}
