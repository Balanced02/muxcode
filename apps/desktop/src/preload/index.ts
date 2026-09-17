// contextBridge: window.mux = MuxApi (docs/ARCHITECTURE.md §4).
// Built generically from IPC_CHANNELS: every "<group>:<method>" becomes window.mux[group][method](...args)
// -> ipcRenderer.invoke(channel, ...args). Events arrive on EVENT_CHANNEL. The preload-local members (MuxLocalKey:
// onEvent, pathForFile) are the only hand-written ones.

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { EVENT_CHANNEL, IPC_CHANNELS, splitChannel } from '@shared/ipc';
import type { MuxApi, MuxEvent, MuxLocalKey } from '@shared/ipc';

function buildApi(): MuxApi {
  const api: Record<string, unknown> = {};
  for (const channel of IPC_CHANNELS) {
    const { group, method } = splitChannel(channel);
    const target = (api[group] ??= {}) as Record<string, unknown>;
    target[method] = (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
  }
  const local: Pick<MuxApi, MuxLocalKey> = {
    onEvent: (cb: (e: MuxEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, payload: MuxEvent) => cb(payload);
      ipcRenderer.on(EVENT_CHANNEL, listener);
      return () => {
        ipcRenderer.removeListener(EVENT_CHANNEL, listener);
      };
    },
    pathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
  };
  Object.assign(api, local);
  return api as unknown as MuxApi;
}

contextBridge.exposeInMainWorld('mux', buildApi());
