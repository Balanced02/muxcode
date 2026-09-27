export const FAKE_TEAM: string;
export const HELPER_ID: string;
export const HELPER_APP: string;
export const PAYLOAD_ZIP: string;
export const PAYLOAD_MANIFEST: string;
export interface FakeCode { identifier?: string; team?: string | null; runtime?: boolean; valid?: boolean; version?: string; cdhash?: string }
export interface FakeManifest { identifier: string; version: string; cdhash: string; bytes?: number }
export function cdhashOf(label: string): string;
export function writeFakeBundle(bundlePath: string, code?: FakeCode): Required<FakeCode>;
export function makeFakePayload(dir: string, o?: { code?: FakeCode; manifest?: Partial<FakeManifest> & Record<string, unknown> }): { code: Required<FakeCode>; manifest: FakeManifest };
