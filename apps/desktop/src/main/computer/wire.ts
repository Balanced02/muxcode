// The MuxCode ↔ computer helper wire (docs/ARCHITECTURE.md §5.21, TF 5.17): schema v1 and its frame codec.
//
// A frame is a 4-byte big-endian length followed by that many bytes of UTF-8 JSON, which must be an object. A length over
// MAX_FRAME_BYTES, or a body that is not a JSON object, closes the connection: nothing after a broken frame can be trusted to line up.
// Inside a good frame everything is read leniently: unknown fields and unknown events are ignored.
//
//   request   {id: number, m: string, p?: object}
//   response  {id, ok: true, r?} | {id, ok: false, e: {code, message}}
//   event     {ev: string, d: object}
//
// `hello` is always the first request. The Swift mirror is native/computer-helper/Sources/HelperCore/Wire.swift, and the fake helper
// (tests/fixtures/fake-computer-helper.mjs) carries its own small codec; the integration test runs the real HelperClient against it.
//
// Coordinates are CoreGraphics global points (origin at the top-left of the main display). Phase A implements hello, ping, status
// and quit; Phase B (view only) adds VIEW_FEATURES below; the rest of HelperMethods is the contract later phases fill in, and
// `hello.features` says which ones a helper has.

import type { FuseState, TccState } from '@shared/computer';

export const HELPER_PROTOCOL = 1;
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;

export type Rect = { x: number; y: number; w: number; h: number };
export type Pt = { x: number; y: number };
export type Mod = 'cmd' | 'shift' | 'option' | 'ctrl' | 'fn';
/** The app main's guard resolved for an action; the helper checks it again against what is really under the point or focus. */
export type Expect = { pid: number; bundleId: string };
/**
 * An app as a grant names it (@shared/computer AppRef): its bundle id AND its signer — Apple (`platform`), a team, or, for code that is
 * neither, its cdhash. `windows`, `watch` and `screenshot` take a list of these, and the helper counts a process only when its bundle
 * id matches one AND its own signature (read by the helper, never taken from the app) is that one's signer.
 */
export type HelperAppIdentity = { bundleId: string; teamId: string | null; platform: boolean; cdhash?: string };

export type HelperErrorCode = 'bad_request' | 'unknown_method' | 'version' | 'busy' | 'not_authorized' | 'no_screen_recording'
  | 'no_accessibility' | 'never_app' | 'not_found' | 'no_window' | 'covered' | 'secure_input' | 'password_field'
  | 'system_combo' | 'not_front' | 'stopped' | 'timeout' | 'internal';

export interface HelloResult {
  protocol: number;
  helperVersion: string;
  build: 'release' | 'dev';
  pid: number;
  bundlePath: string;
  /** Whether macOS charges the helper's permissions to the helper itself (it was launched through LaunchServices); null when the
   *  private call that answers it is gone. When false the helper refuses everything but hello and quit (TF 5.17). */
  responsibleSelf: boolean | null;
  /** The methods this helper answers besides hello, e.g. ['ping', 'quit', 'status'] in Phase A. */
  features: string[];
  /** false when the helper's bundle sits inside another app's bundle: macOS attributes such an app's permission prompts to the outer
   *  app (TF 5.17, 2026-09-27), so the helper refuses everything but hello and quit, and main stops. Absent from an older helper. */
  standalone?: boolean;
  /** What the helper's exec screen found in this connection's launch (e.g. "environment ELECTRON_RUN_AS_NODE"), null when clean. Only
   *  a dev helper accepts such a peer, and answers it no method that uses or asks for a grant (`screenshot`, `requestPermission`,
   *  `keyWatch`, `captureDisplayForTest`: `not_authorized`) and `windows` without titles (CC-SEC-2). Absent from an older helper. */
  peerScreen?: string | null;
}

export interface HelperStatus {
  screenRecording: TccState;
  accessibility: TccState;
  secureInput: boolean;
  fuses: FuseState;
  peerRefusals: number;
}

export interface HelperWindow {
  id: number; pid: number; bundleId: string | null; title?: string; frame: Rect; layer: number;
  onScreen: boolean; displayId: number; sharing: number;
}

/** Schema v1: method -> [params, result]. */
export interface HelperMethods {
  hello: [{ protocol: number; appVersion: string }, HelloResult];
  status: [Record<string, never>, HelperStatus];
  ping: [Record<string, never>, Record<string, never>];
  quit: [Record<string, never>, Record<string, never>];
  requestPermission: [{ kind: 'screenRecording' | 'accessibility' }, { opened: boolean }];
  displays: [Record<string, never>, { id: number; frame: Rect; visibleFrame: Rect; scale: number; main: boolean }[]];
  /** `teamId` only when the helper verified it (an Apple-issued certificate for that team, or a Mac App Store signature); `signed` is
   *  platform or such a team; `cdhash` is the running code's. `enclosing`: the bundle ids of the apps its bundle sits inside, outermost
   *  first ([] for an app of its own); an app inside a never-listed one is never-listed too (@shared/computer enclosingNeverReason), and
   *  the helper leaves out a nested app whose surrounding app it cannot identify. An older helper omits it. */
  apps: [Record<string, never>, { pid: number; bundleId: string; name: string; teamId: string | null; platform: boolean; signed: boolean;
    cdhash: string | null; category: string | null; active: boolean; hidden: boolean; bundlePath: string; enclosing?: string[] }[]];
  /** `regular`: the app has a Dock presence (a running copy's activation policy is regular, else its Info.plist has neither
   *  LSUIElement nor LSBackgroundOnly); null when neither can be read without a prompt. Main refuses `false` (APP_BACKGROUND).
   *  `enclosing` as for `apps` (a nested app whose surrounding app the helper cannot identify is `not_found`). */
  resolveApp: [{ bundleId: string }, { bundleId: string; name: string; teamId: string | null; platform: boolean; signed: boolean;
    cdhash: string | null; category: string | null; installed: boolean; running: boolean; pids: number[]; regular: boolean | null;
    enclosing?: string[] }];
  icon: [{ bundleId: string; px: number }, { png: string }];
  windows: [{ apps: HelperAppIdentity[]; titles: boolean }, HelperWindow[]];
  watch: [{ apps: HelperAppIdentity[]; maxHz: number; owner: boolean }, Record<string, never>];
  unwatch: [Record<string, never>, Record<string, never>];
  activity: [Record<string, never>, { mouseIdleMs: number; keyIdleMs: number; front: { bundleId: string; name: string } | null }];
  setOverlays: [{ windowIds: number[]; stopBar: Rect | null }, Record<string, never>];
  /** `maxBytes` (Phase B): a JPEG over it is encoded again 10 quality points lower, down to 60 (the CLI's 512 KB image cap, TF 5.14);
   *  `quality` in the result is the one used. Only the listed apps are in the picture (bundle id AND signer); a never-listed one is
   *  `never_app`. */
  screenshot: [{ apps: HelperAppIdentity[]; displayId: number; crop: 'apps' | 'display'; maxEdge: number; format: 'jpeg' | 'png';
    quality?: number; maxBytes?: number; background: 'black' | 'clear' }, { data: string; mediaType: string; width: number; height: number;
    displayId: number; origin: Pt; scale: number; windows: { id: number; bundleId: string; frame: Rect }[]; sha256: string; quality?: number }];
  patch: [{ apps: HelperAppIdentity[]; at: Pt; size: number }, { sha256: string }];
  hitTest: [Pt, { windowId: number; pid: number; bundleId: string | null; name: string; overlay: boolean; muxcode: boolean; stopBar: boolean }];
  elementAt: [Pt, { role: string; subrole?: string; label?: string } | null];
  focused: [Record<string, never>, { pid: number; bundleId: string | null; role?: string; subrole?: string; secure: boolean; secureInput: boolean }];
  activate: [{ bundleId: string }, { launched: boolean; activated: boolean }];
  click: [Pt & { button: 'left' | 'right' | 'middle'; count: 1 | 2; mods: Mod[]; expect: Expect }, { label?: string }];
  drag: [{ from: Pt; to: Pt; expect: Expect }, Record<string, never>];
  scroll: [Pt & { dx: number; dy: number; expect: Expect }, Record<string, never>];
  keys: [{ combos: { key: string; mods: Mod[] }[]; repeat: number; expect: Expect }, Record<string, never>];
  type: [{ text: string; expect: Expect }, { chars: number }];
  stop: [Record<string, never>, Record<string, never>];
  /**
   * Phase B: the Stop key (owner decision 4, a DOUBLE Esc). With `escape: true` the helper watches the keyboard and sends an `escape`
   * event for every Esc key-down (not auto-repeat, not one it posted itself); main decides what two of them within 400 ms mean. It never
   * swallows a key. It needs a keyboard event tap, which macOS allows only once the helper holds Accessibility (or Input Monitoring):
   * without either, `available` is false and nothing is asked for — the owner stops with the Stop bar or the menu-bar item instead.
   */
  keyWatch: [{ escape: boolean }, { available: boolean }];
  /** Dev helpers built with `--capture-test` only: one full-display PNG per launch, within an hour of the build (CC-SEC-2). */
  captureDisplayForTest: [{ displayId: number }, { data: string }];
}
export type HelperMethod = keyof HelperMethods;
export type ParamsOf<M extends HelperMethod> = HelperMethods[M][0];
export type ResultOf<M extends HelperMethod> = HelperMethods[M][1];

/** Events: windows {windows} · owner {active, mouseIdleMs, keyIdleMs, front} · apps {} · displays {} · tcc {screenRecording,
 *  accessibility} · overlayCheck {ok, unprotected} · escape {} (Phase B, only while keyWatch is on). */
export type HelperEventName = 'windows' | 'owner' | 'apps' | 'displays' | 'tcc' | 'overlayCheck' | 'escape';

/** The methods a helper must list in `hello.features` for main to use it at all (Phase A). */
export const REQUIRED_FEATURES: readonly HelperMethod[] = ['ping', 'status', 'quit'];

/**
 * The methods view-only computer control uses (Phase B). A helper without all of them still connects (Settings shows it), but no
 * computer tool runs on it: "The computer helper is older than this MuxCode". A release helper always matches: its version must.
 */
export const VIEW_FEATURES: readonly HelperMethod[] = [
  'displays', 'apps', 'resolveApp', 'icon', 'windows', 'watch', 'unwatch', 'setOverlays', 'screenshot', 'requestPermission', 'keyWatch', 'stop',
];

/** Main's per-request budgets (§5.21). Two timeouts in a row mark the helper unhealthy, and main restarts it. */
export const HELPER_TIMEOUTS_MS = {
  screenshot: 10_000,
  input: 5_000,
  requestPermission: 60_000,
  default: 3_000,
} as const;
const INPUT_METHODS: ReadonlySet<string> = new Set(['click', 'drag', 'scroll', 'keys', 'type', 'activate']);

export function timeoutFor(method: string): number {
  if (method === 'screenshot' || method === 'captureDisplayForTest') return HELPER_TIMEOUTS_MS.screenshot;
  if (method === 'requestPermission') return HELPER_TIMEOUTS_MS.requestPermission;
  if (INPUT_METHODS.has(method)) return HELPER_TIMEOUTS_MS.input;
  return HELPER_TIMEOUTS_MS.default;
}

export type HelperRequest = { id: number; m: string; p?: Record<string, unknown> };
export type HelperResponse =
  | { id: number; ok: true; r?: unknown }
  | { id: number; ok: false; e: { code: string; message: string } };
export type HelperEvent = { ev: string; d: Record<string, unknown> };
export type HelperInbound = { kind: 'response'; frame: HelperResponse } | { kind: 'event'; frame: HelperEvent } | { kind: 'other' };

/** A frame the codec cannot accept; the connection must be closed. */
export class FrameError extends Error {
  readonly code: 'oversize' | 'not_object' | 'bad_json';
  constructor(code: 'oversize' | 'not_object' | 'bad_json', message: string) {
    super(message);
    this.name = 'FrameError';
    this.code = code;
  }
}

export function encodeFrame(body: Record<string, unknown>): Buffer {
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  if (json.length > MAX_FRAME_BYTES) throw new FrameError('oversize', `A ${json.length}-byte frame is over the ${MAX_FRAME_BYTES}-byte limit`);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return Buffer.concat([head, json]);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reassembles frames from socket chunks. `push` returns every complete frame so far, or throws FrameError. */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);
  private readonly max: number;

  constructor(max: number = MAX_FRAME_BYTES) {
    this.max = max;
  }

  push(chunk: Buffer): Record<string, unknown>[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const out: Record<string, unknown>[] = [];
    for (;;) {
      if (this.buf.length < 4) return out;
      const length = this.buf.readUInt32BE(0);
      // Refused from the header alone: waiting for 4 GB to arrive before saying no would be the attack.
      if (length > this.max) throw new FrameError('oversize', `A frame of ${length} bytes is over the ${this.max}-byte limit`);
      if (this.buf.length < 4 + length) return out;
      const body = this.buf.subarray(4, 4 + length);
      this.buf = this.buf.subarray(4 + length);
      let value: unknown;
      try {
        value = JSON.parse(body.toString('utf8'));
      } catch {
        throw new FrameError('bad_json', 'A frame is not valid JSON');
      }
      if (!isObject(value)) throw new FrameError('not_object', 'A frame is not a JSON object');
      out.push(value);
    }
  }

  /** Bytes held for a frame that has not finished arriving. */
  get pending(): number {
    return this.buf.length;
  }
}

/** Classifies a decoded frame from the helper, leniently: a response needs a numeric id and a boolean ok, an event a string name. */
export function classifyInbound(frame: Record<string, unknown>): HelperInbound {
  if (typeof frame.id === 'number' && typeof frame.ok === 'boolean') {
    if (frame.ok) return { kind: 'response', frame: { id: frame.id, ok: true, r: frame.r } };
    const e = isObject(frame.e) ? frame.e : {};
    return {
      kind: 'response',
      frame: { id: frame.id, ok: false, e: { code: typeof e.code === 'string' ? e.code : 'internal', message: typeof e.message === 'string' ? e.message : '' } },
    };
  }
  if (typeof frame.ev === 'string') return { kind: 'event', frame: { ev: frame.ev, d: isObject(frame.d) ? frame.d : {} } };
  return { kind: 'other' };
}
