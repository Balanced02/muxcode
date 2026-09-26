// contextBridge for the computer-control overlay windows (docs/ARCHITECTURE.md §5.21): `window.muxOverlay` and nothing else — no
// `window.mux`, no IPC channel of the app. Main sends the overlay's view on `mux:computer-overlay` to overlay webContents only, and
// accepts `mux:overlay` requests only from them (isOverlaySender).

import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { OVERLAY_MODEL_CHANNEL, OVERLAY_REQUEST_CHANNEL } from '@shared/computer';
import type { MuxOverlayApi, OverlayRequest, OverlayView } from '@shared/computer';

let latest: OverlayView | undefined;
const listeners = new Set<(view: OverlayView) => void>();
ipcRenderer.on(OVERLAY_MODEL_CHANNEL, (_event: IpcRendererEvent, view: OverlayView) => {
  latest = view;
  for (const cb of listeners) cb(view);
});

const request = (r: OverlayRequest) => ipcRenderer.invoke(OVERLAY_REQUEST_CHANNEL, r);

const api: MuxOverlayApi = {
  onModel(cb) {
    listeners.add(cb);
    if (latest) cb(latest);
    return () => {
      listeners.delete(cb);
    };
  },
  stop: async () => {
    await request({ type: 'stop' });
  },
  pointer(overBar) {
    void request({ type: 'pointer', overBar: overBar === true }).catch(() => undefined);
  },
};

contextBridge.exposeInMainWorld('muxOverlay', api);
