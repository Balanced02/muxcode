// A web monitor's page picture (lib/snapshotImages): the Office's desk texture draws it once it is `ready`, and the DOM monitors
// show "Couldn't show the picture" when it failed. No src: `none`.

import { useCallback, useSyncExternalStore } from 'react';
import { onSnapshotImage, snapshotImage, type SnapshotImageView } from '../../../../lib/snapshotImages';

export type SnapshotImageState = { status: 'none'; image?: undefined } | SnapshotImageView;

const NONE: SnapshotImageState = Object.freeze({ status: 'none' as const });

export function useSnapshotImage(src?: string): SnapshotImageState {
  const subscribe = useCallback((cb: () => void) => (src ? onSnapshotImage(src, cb) : () => undefined), [src]);
  const get = useCallback((): SnapshotImageState => (src ? snapshotImage(src) : NONE), [src]);
  return useSyncExternalStore(subscribe, get, get);
}
