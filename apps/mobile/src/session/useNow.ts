// A clock that ticks slowly, so "18m" becomes "19m" without a render per second.
//
// One timer for the whole screen rather than one per row: forty session rows each holding their own interval is forty
// wake-ups a second on a device that is trying to stay asleep.

import { useEffect, useState } from 'react';

/** `period` is how coarse the reading has to be: a minute for a list of relative times, a second for a running turn. */
export function useNow(period = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), period);
    return () => clearInterval(timer);
  }, [period]);
  return now;
}
