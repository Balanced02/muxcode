// Can this machine run the Office view (DESIGN §6.1 "Agents view styles", Night shift)? Main chunk: no three imports.
//
// Probed once per run: a WebGL 2 context that refuses a major performance caveat (a software rasteriser would spin the fans for a
// decorative view), released at once with WEBGL_lose_context so the probe never holds a context the Office will need. When it
// fails, Office is offered disabled with this reason and the tab falls back to Graph — never a blank canvas.

import type { OfficeSupport } from '@shared/agents/viewModel';

export const OFFICE_UNSUPPORTED = "Office needs WebGL 2 with hardware graphics, which isn't available here.";

let cached: OfficeSupport | undefined;

function probe(): OfficeSupport {
  try {
    if (typeof document === 'undefined') return { ok: false, reason: OFFICE_UNSUPPORTED };
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true }) as WebGL2RenderingContext | null;
    if (!gl) return { ok: false, reason: OFFICE_UNSUPPORTED };
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { ok: true };
  } catch {
    return { ok: false, reason: OFFICE_UNSUPPORTED };
  }
}

/** Whether WebGL 2 with hardware graphics is available (probed once per run). */
export function officeSupport(): OfficeSupport {
  cached ??= probe();
  return cached;
}

/** Tests: forget the probe's answer. */
export function resetOfficeSupport(): void {
  cached = undefined;
}
