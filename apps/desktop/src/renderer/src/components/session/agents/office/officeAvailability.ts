// Whether the Agents tab may offer the Office view (DESIGN §6.1 "Agents view styles": only styles that are actually built are
// offered). Main chunk: no three imports.
//
// The Office view is the lazy `OfficeView` chunk and its scene. With it built, the WebGL probe decides: a machine without WebGL 2
// on hardware graphics gets Office disabled with the probe's reason on the toggle and in Settings, and the tab shows Graph.
// tests/unit/rendererChunks.test.ts reads this flag from source to switch on its three.js and asset checks.

import type { OfficeSupport } from '@shared/agents/viewModel';
import { officeSupport } from './webglSupport';

/** The Office chunk (office/OfficeView.tsx and its scene) is built. */
export const OFFICE_VIEW_BUILT = true;

export const OFFICE_NOT_BUILT = "The Office view isn't in this build yet.";

export function officeAvailability(): OfficeSupport {
  return OFFICE_VIEW_BUILT ? officeSupport() : { ok: false, reason: OFFICE_NOT_BUILT };
}
