/// <reference types="vite/client" />

import type { MuxApi } from '@shared/ipc';

declare global {
  interface Window {
    /** Exposed by src/preload/index.ts. Absent in a plain browser (the renderer then uses the mock). */
    mux?: MuxApi;
  }
}

export {};
