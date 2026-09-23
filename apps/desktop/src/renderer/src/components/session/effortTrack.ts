// Geometry of the Effort dragger (EffortControl.tsx; DESIGN §6.1, ARCHITECTURE §5.8). Pure arithmetic over "n stops evenly spaced along a
// track", kept out of the component so the snapping rules can be read and tested without a DOM: the seven effort choices sit at fixed
// fractions, a pointer lands on the nearest **enabled** stop (a level the model lacks is drawn but never landed on), and the keyboard
// steps between enabled stops without wrapping — a slider's ends are ends (WAI-ARIA slider pattern), unlike the radio group this replaced.

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Where stop `index` of `count` evenly spaced stops sits along the track, 0..1 (0 when there is nothing to spread). */
export function stopFraction(index: number, count: number): number {
  if (count <= 1) return 0;
  return clamp(index, 0, count - 1) / (count - 1);
}

/** What a pointer is measured against: the track element's box (getBoundingClientRect). */
export interface TrackRect {
  left: number;
  width: number;
}

/**
 * The enabled stop nearest pointer `x`. The stops span the track inset by `inset` px at each end (the thumb's radius — the first and last
 * sit that far in), and an `x` outside the track clamps to the end stops, so a drag that runs past the popover keeps the thumb parked at
 * Default or Ultracode. An exact tie keeps the lower stop, so the same position reads the same dragging left or right.
 * Returns -1 when no stop is enabled.
 */
export function stopAtPoint(x: number, rect: TrackRect, enabled: readonly boolean[], inset = 0): number {
  const span = Math.max(0, rect.width - inset * 2);
  const t = span > 0 ? clamp((x - rect.left - inset) / span, 0, 1) : 0;
  const ideal = t * Math.max(0, enabled.length - 1);
  let best = -1;
  let bestDistance = Infinity;
  for (let i = 0; i < enabled.length; i++) {
    const distance = Math.abs(i - ideal);
    if (enabled[i] && distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  }
  return best;
}

/** The next enabled stop from `from` towards `dir` (+1 right / -1 left), skipping disabled ones; `from` itself at the end (no wrap). */
export function stepStop(from: number, dir: 1 | -1, enabled: readonly boolean[]): number {
  for (let i = from + dir; i >= 0 && i < enabled.length; i += dir) if (enabled[i]) return i;
  return enabled[from] ? from : edgeStop(dir === 1 ? 'last' : 'first', enabled);
}

/** The first or last enabled stop (Home / End). -1 when no stop is enabled. */
export function edgeStop(edge: 'first' | 'last', enabled: readonly boolean[]): number {
  const order = [...enabled.keys()];
  if (edge === 'last') order.reverse();
  return order.find((i) => enabled[i]) ?? -1;
}
