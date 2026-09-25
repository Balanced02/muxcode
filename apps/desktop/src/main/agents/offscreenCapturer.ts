// The locked-down off-screen browser behind page snapshots (ARCHITECTURE §5.8f; PageSnapshots.ts is the policy, queue and cache).
// A page an agent fetches is loaded once more by MuxCode, to show a picture of it on the agent's monitor. That page is untrusted, and
// loading it is MuxCode's own request from the owner's Mac, so the browser that does it can do almost nothing:
//
//   - an in-memory partition (SNAPSHOT_PARTITION, no "persist:", cache off): nothing reaches the disk, nothing is shared with the app;
//   - JavaScript off, sandboxed, no node, no preload, no plugins, WebGL off, dev tools off, audio muted, dialogs off;
//   - every request (the page, each redirect, each subresource) passes onBeforeRequest: http(s) only (data: for subresources), never a
//     host on this Mac or its network, and a name only when every address DNS gives for it is public;
//   - every connection goes through snapshotProxy.ts on 127.0.0.1 (loopback included: `<-loopback>`), which resolves each name again,
//     checks every address, and connects to exactly the address it checked — so a name that answers differently the second time (DNS
//     rebinding) is refused there, and never reached. A page whose own host the proxy refuses ends as `local`. Chromium itself resolves
//     nothing; no capture starts until the proxy is set. The proxy answers only requests carrying its random per-start credential,
//     which these windows' `login` handler gives Chromium for that proxy's own challenge and nothing else (no other webContents ever
//     sees it), so no other process on the Mac can use it as an open proxy;
//   - no Cookie or Authorization header goes out, no Set-Cookie comes in;
//   - every permission denied, downloads cancelled (`not-page`), popups denied, a site's HTTP auth cancelled, no client certificate ever
//     chosen (app 'select-client-certificate': Electron's default would pick the first one from the login keychain), and a bad server
//     certificate always refused (app 'certificate-error', whatever another handler might decide for the app's own windows);
//   - a hard timeout, after which whatever painted is the picture; a crash ends the capture and the window is replaced;
//   - a memory cap: the renderer processes a capture uses (the page's, and one per cross-site frame) are checked every
//     MEMORY_CHECK_MS, and past SNAPSHOT_MEMORY_MAX_KB together the capture fails and its window is destroyed (a compressed page that
//     inflates to gigabytes of markup took one renderer to 4 GB in 8 s before this);
//   - a PDF is `not-page` from its response headers, before any viewer is involved.
// At most SNAPSHOT_CONCURRENCY windows exist, reused between captures and destroyed after idleMs without one. index.ts filters these
// windows out of everything that counts the app's windows (appWindows()).
//
// `import type` only: index.ts passes the real BrowserWindow, session and app, the tests pass fakes.

import { promises as dns } from 'node:dns';
import type {
  App, BeforeSendResponse, BrowserWindow, CallbackResponse, Certificate, DownloadItem, Event as ElectronEvent, HeadersReceivedResponse, NativeImage,
  OnBeforeRedirectListenerDetails, OnBeforeRequestListenerDetails, OnBeforeSendHeadersListenerDetails, OnHeadersReceivedListenerDetails, OnResponseStartedListenerDetails,
  Session, WebContents, session as electronSession,
} from 'electron';
import {
  SNAPSHOT_CONCURRENCY, SNAPSHOT_MAX_BYTES, hostIsLocal, hostIsLoopback, ipIsLocal, type CaptureResult, type PageCapturer,
} from './PageSnapshots';
import { startSnapshotProxy, type SnapshotProxy, type SnapshotProxyOptions, type SnapshotResolver } from './snapshotProxy';

/** The snapshot browser's session: in memory only (never "persist:"), shared with nothing else. */
export const SNAPSHOT_PARTITION = 'mux-page-snapshots';
/** The page's viewport, CSS px at device scale 1: a laptop-sized desktop layout. */
export const SNAPSHOT_VIEWPORT = { width: 1280, height: 800 } as const;
/** The picture kept: the largest monitor (the Office close-up's 1024-wide page area) needs no more. */
export const SNAPSHOT_IMAGE = { width: 1024, height: 640 } as const;
export const SNAPSHOT_JPEG_QUALITY = 72;
const SNAPSHOT_JPEG_FALLBACK_QUALITY = 50;
/** A window unused this long is destroyed (its renderer process with it). */
export const SNAPSHOT_IDLE_MS = 60_000;
/** After the page finished loading, the paint this long is given to settle (web fonts, late images) before the picture. */
export const SNAPSHOT_SETTLE_MS = 250;
/** A DNS pre-check that takes longer than this counts as failed (the request is cancelled). */
export const SNAPSHOT_DNS_TIMEOUT_MS = 2_000;
/** A load that fails with ERR_ABORTED or ERR_FAILED waits this long for the download that may have caused it (a PDF, a file). */
const DOWNLOAD_GRACE_MS = 200;
/** How long a reused window may take to finish its reset to about:blank before the next page loads anyway. */
const RESET_WAIT_MS = 1_000;
/** The working set (KB) the renderers of one capture may use together before it is stopped and its window destroyed. */
export const SNAPSHOT_MEMORY_MAX_KB = 1024 * 1024;
/** How often a running capture's memory is checked (a page inflating fast overshoots the cap by at most this much growth). */
export const MEMORY_CHECK_MS = 250;
/** Frames per second while a page loads, and between captures. */
const LOADING_FPS = 10;
const IDLE_FPS = 1;

export interface OffscreenElectron {
  BrowserWindow: typeof BrowserWindow;
  session: typeof electronSession;
  /** getAppMetrics: the memory cap (a fake without it has none). */
  app: Pick<App, 'on' | 'off'> & Partial<Pick<App, 'getAppMetrics'>>;
}

export interface OffscreenCapturerOptions {
  /** The User-Agent pages see (chromeLikeUserAgent(app.userAgentFallback)). */
  userAgent: string;
  /** Every address a name resolves to, for the early check in onBeforeRequest. Default: dns.promises.lookup(host, { all: true, verbatim: true }). */
  lookup?: (host: string) => Promise<string[]>;
  /** The pinning proxy's resolver (snapshotProxy.ts). Default: the system's. */
  resolve?: SnapshotResolver;
  /** Test seam: default startSnapshotProxy. */
  startProxy?: (o: SnapshotProxyOptions) => Promise<SnapshotProxy>;
  idleMs?: number;
  settleMs?: number;
  /** Test seam: default SNAPSHOT_DNS_TIMEOUT_MS. */
  dnsTimeoutMs?: number;
  /** Test seam: default SNAPSHOT_MEMORY_MAX_KB. */
  memoryMaxKb?: number;
}

/** app.userAgentFallback without the "Electron/x" and "MuxCode/x" tokens: what a page sees is a plain Chrome on a Mac. */
export function chromeLikeUserAgent(ua: string): string {
  return String(ua ?? '')
    .replace(/\s*\bElectron\/\S+/gi, '')
    .replace(/\s*\bmuxcode(?:[-\w]*)?\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

type DnsVerdict = 'public' | 'local' | 'failed';

interface Capture {
  allowLocal: boolean;
  /** The ids of the requests this capture made (onResponseStarted of a late request of an earlier page must not end this one). */
  requests: Set<number>;
  /** DNS answers, per host, for this capture. */
  dns: Map<string, Promise<DnsVerdict>>;
  /** Why the page itself (the main frame) was cancelled, when it was. */
  mainBlocked?: 'local' | 'other';
  /** The host of the page's latest main-frame request (a redirect moves it): the proxy refusing it ends the capture as `local`. */
  mainHost?: string;
  downloaded: boolean;
  /** The first way the capture ended early (local, not-page, crashed, aborted); the capture returns it. */
  outcome?: CaptureResult;
  end(r: CaptureResult): void;
  ended: Promise<CaptureResult>;
}

interface Slot {
  win: BrowserWindow;
  wcId: number;
  busy: boolean;
  dead: boolean;
  idle?: NodeJS.Timeout;
  /** The latest full frame painted: the picture when capturePage() comes back empty under offscreen rendering. */
  lastPaint?: NativeImage;
  current?: Capture;
  /** The reset to about:blank after the last capture, while it loads. The next capture waits for it: that load's did-finish-load
   *  would otherwise settle the next page's loadURL early (Electron's loadURL listens for any main-frame finish), and the picture
   *  would be taken before the page even started. */
  reset?: Promise<void>;
}

const fail = (reason: Extract<CaptureResult, { ok: false }>['reason']): CaptureResult => ({ ok: false, reason });
const delay = <T>(ms: number, value: T): Promise<T> => new Promise((resolve) => {
  const t = setTimeout(() => resolve(value), ms);
  t.unref?.();
});

async function defaultLookup(host: string): Promise<string[]> {
  const answers = await dns.lookup(host, { all: true, verbatim: true });
  return answers.map((a) => a.address);
}

/** A main-frame response that is a PDF (Content-Type, any case): not a web page, and no viewer is ever started for it. */
function isPdf(headers: Record<string, string[] | string> | undefined): boolean {
  for (const [k, v] of Object.entries(headers ?? {})) {
    if (k.toLowerCase() !== 'content-type') continue;
    const type = String(Array.isArray(v) ? v[0] ?? '' : v).split(';')[0]!.trim().toLowerCase();
    if (type === 'application/pdf' || type === 'application/x-pdf') return true;
  }
  return false;
}

/** Removes the named headers (any case) from a header record; the record is copied. */
function withoutHeaders<T extends Record<string, unknown>>(headers: T | undefined, names: readonly string[]): T {
  const out = { ...(headers ?? {}) } as Record<string, unknown>;
  for (const key of Object.keys(out)) if (names.includes(key.toLowerCase())) delete out[key];
  return out as T;
}

export function createOffscreenCapturer(electron: OffscreenElectron, o: OffscreenCapturerOptions): PageCapturer {
  const lookup = o.lookup ?? defaultLookup;
  const idleMs = o.idleMs ?? SNAPSHOT_IDLE_MS;
  const settleMs = o.settleMs ?? SNAPSHOT_SETTLE_MS;
  const dnsTimeoutMs = o.dnsTimeoutMs ?? SNAPSHOT_DNS_TIMEOUT_MS;
  const memoryMaxKb = o.memoryMaxKb ?? SNAPSHOT_MEMORY_MAX_KB;
  const slots: Slot[] = [];
  const waiters: ((slot: Slot | undefined) => void)[] = [];
  let ses: Session | undefined;
  let proxy: SnapshotProxy | undefined;
  let ready: Promise<Session> | undefined;
  let disposed = false;

  const slotOf = (id: number | undefined): Slot | undefined => (id === undefined ? undefined : slots.find((s) => s.wcId === id));
  const owns = (contents: { id: number } | null | undefined): boolean => !!contents && slots.some((s) => s.wcId === contents.id);

  // Never a client certificate for a snapshot page: without this, Electron answers a server's certificate request with the first
  // certificate in the login keychain.
  const onClientCertificate = (
    event: ElectronEvent, contents: WebContents | null, _url: string, _list: Certificate[], callback: (certificate?: Certificate) => void,
  ): void => {
    if (!owns(contents)) return;
    event.preventDefault();
    callback();
  };
  electron.app.on('select-client-certificate', onClientCertificate);
  // A server certificate that does not verify is refused for a snapshot page (Chromium's default, made explicit so no app-wide handler
  // added later can ever trust one here).
  const onCertificateError = (
    event: ElectronEvent, contents: WebContents | null, _url: string, _error: string, _certificate: Certificate, callback: (trust: boolean) => void,
  ): void => {
    if (!owns(contents)) return;
    event.preventDefault();
    callback(false);
  };
  electron.app.on('certificate-error', onCertificateError);

  // ---- the session ----

  /** The proxy refused `host`: a capture whose page is on it ends as `local` (a subresource's refusal just drops that resource). */
  function proxyRefused(host: string): void {
    for (const slot of slots) {
      const cap = slot.current;
      if (!cap || cap.mainHost !== host) continue;
      cap.mainBlocked ??= 'local';
      cap.end(fail('local'));
      stopQuietly(slot);
    }
  }

  /**
   * The session, once: the pinning proxy started and set as the session's only way out (loopback included). Nothing loads before that
   * is done; if it fails, the capture fails and the next one tries again.
   */
  function sessionReady(): Promise<Session> {
    ready ??= (async () => {
      const started = await (o.startProxy ?? startSnapshotProxy)({
        ...(o.resolve ? { resolve: o.resolve } : {}),
        allowLoopback: () => slots.some((s) => s.current?.allowLocal === true),
        onRefused: proxyRefused,
      });
      if (disposed) {
        await started.close();
        throw new Error('disposed');
      }
      proxy = started;
      const s = sessionOf();
      // Every connection through the proxy — `<-loopback>` removes Chromium's implicit direct route to localhost / 127.0.0.1 / [::1].
      // The CLI's own WebFetch ignores the system proxy too; a page's picture never goes through the owner's.
      await s.setProxy({ mode: 'fixed_servers', proxyRules: `http://${started.host}:${started.port}`, proxyBypassRules: '<-loopback>' });
      return s;
    })().catch((err: unknown) => {
      ready = undefined;
      const p = proxy;
      proxy = undefined;
      void p?.close().catch(() => undefined);
      throw err;
    });
    return ready;
  }

  function sessionOf(): Session {
    if (ses) return ses;
    const s = electron.session.fromPartition(SNAPSHOT_PARTITION, { cache: false });
    s.setUserAgent(o.userAgent);
    s.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    s.setSpellCheckerEnabled(false);
    s.on('will-download', (event: ElectronEvent, item: DownloadItem, contents: WebContents) => {
      event.preventDefault();
      try {
        item.cancel?.();
      } catch {
        /* already gone */
      }
      const cap = slotOf(contents?.id)?.current;
      if (cap) {
        cap.downloaded = true;
        cap.end(fail('not-page'));
      }
    });
    s.webRequest.onBeforeRequest((details, callback) => {
      void beforeRequest(details, callback);
    });
    s.webRequest.onBeforeSendHeaders((details: OnBeforeSendHeadersListenerDetails, callback: (r: BeforeSendResponse) => void) => {
      callback({ requestHeaders: withoutHeaders(details.requestHeaders, ['cookie', 'authorization']) });
    });
    s.webRequest.onHeadersReceived((details: OnHeadersReceivedListenerDetails, callback: (r: HeadersReceivedResponse) => void) => {
      // A PDF as the page itself: not a web page (Chromium would hand it to its PDF viewer, an extension this session refuses anyway).
      const cap = details.resourceType === 'mainFrame' ? slotOf(details.webContentsId)?.current : undefined;
      if (cap && cap.requests.has(details.id) && isPdf(details.responseHeaders)) {
        cap.end(fail('not-page'));
        callback({ cancel: true });
        return;
      }
      callback({ responseHeaders: withoutHeaders(details.responseHeaders, ['set-cookie']) });
    });
    // The address each response came from: a redirect's (documented) and every response's (Electron sets `ip` on the details of
    // every response event when it knows it, though its typings list it on onBeforeRedirect only).
    s.webRequest.onBeforeRedirect((details: OnBeforeRedirectListenerDetails) => responseStarted(details));
    s.webRequest.onResponseStarted((details: OnResponseStartedListenerDetails) => responseStarted(details));
    ses = s;
    return s;
  }

  async function beforeRequest(details: OnBeforeRequestListenerDetails, callback: (r: CallbackResponse) => void): Promise<void> {
    let verdict: 'allow' | 'local' | 'other';
    const slot = slotOf(details.webContentsId);
    const cap = slot?.current;
    cap?.requests.add(details.id);
    if (cap && details.resourceType === 'mainFrame') {
      try {
        cap.mainHost = new URL(details.url).hostname;
      } catch {
        /* judged below */
      }
    }
    try {
      verdict = await judge(details.url, details.resourceType === 'mainFrame', cap);
    } catch {
      verdict = 'other';
    }
    if (verdict === 'allow') {
      callback({});
      return;
    }
    if (details.resourceType === 'mainFrame' && cap) cap.mainBlocked ??= verdict;
    callback({ cancel: true });
  }

  /** Whether one request may go out. */
  async function judge(url: string, mainFrame: boolean, cap: Capture | undefined): Promise<'allow' | 'local' | 'other'> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return 'other';
    }
    if (u.protocol === 'data:') return mainFrame ? 'other' : 'allow';
    if (url === 'about:blank') return 'allow';
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'other';
    const allowLocal = cap?.allowLocal === true;
    const host = u.hostname;
    if (hostIsLocal(host) && !(allowLocal && hostIsLoopback(host))) return 'local';
    if (ipIsLocal(host) !== undefined) return 'allow';   // a public address literal
    const dnsVerdict = await resolve(host, cap);
    return dnsVerdict === 'public' ? 'allow' : dnsVerdict === 'local' ? 'local' : 'other';
  }

  /** Every address the name has must be public (or loopback under the override); a failure or a timeout refuses it. */
  function resolve(host: string, cap: Capture | undefined): Promise<DnsVerdict> {
    const cached = cap?.dns.get(host);
    if (cached) return cached;
    const allowLocal = cap?.allowLocal === true;
    const check = Promise.race([
      lookup(host).then((addresses): DnsVerdict => {
        if (!Array.isArray(addresses) || addresses.length === 0) return 'failed';
        const local = addresses.some((a) => ipIsLocal(a) !== false && !(allowLocal && hostIsLoopback(a)));
        return local ? 'local' : 'public';
      }, (): DnsVerdict => 'failed'),
      delay<DnsVerdict>(dnsTimeoutMs, 'failed'),
    ]);
    cap?.dns.set(host, check);
    return check;
  }

  function responseStarted(details: OnResponseStartedListenerDetails | OnBeforeRedirectListenerDetails): void {
    const slot = slotOf(details.webContentsId);
    const cap = slot?.current;
    if (!slot || !cap || !cap.requests.has(details.id)) return;
    const raw = (details as { ip?: unknown }).ip;
    const ip = typeof raw === 'string' ? raw : '';
    // Through the proxy, the address is the proxy's own (the proxy checked the site's). Anything else reached a site directly, which
    // should never happen: judged as the site's address.
    if (!ip || (proxy && ip === proxy.host)) return;
    if (ipIsLocal(ip) !== false && !(cap.allowLocal && hostIsLoopback(ip))) {
      cap.end(fail('local'));
      stopQuietly(slot);
    }
  }

  // ---- windows ----

  function createSlot(): Slot {
    const win = new electron.BrowserWindow({
      show: false, width: SNAPSHOT_VIEWPORT.width, height: SNAPSHOT_VIEWPORT.height, useContentSize: true, frame: false, focusable: false,
      skipTaskbar: true, paintWhenInitiallyHidden: true,
      webPreferences: {
        offscreen: { deviceScaleFactor: 1 },
        session: sessionOf(),
        javascript: false,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        images: true,
        webgl: false,
        plugins: false,
        experimentalFeatures: false,
        enableWebSQL: false,
        spellcheck: false,
        devTools: false,
        backgroundThrottling: false,
        autoplayPolicy: 'document-user-activation-required',
        navigateOnDragDrop: false,
        disableDialogs: true,
        safeDialogs: true,
        zoomFactor: 1,
      },
    });
    const contents = win.webContents;
    const slot: Slot = { win, wcId: contents.id, busy: false, dead: false };
    slots.push(slot);
    try {
      contents.setAudioMuted(true);
    } catch {
      /* not supported here */
    }
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const httpOnly = (event: { url: string; preventDefault(): void }, main: boolean) => {
      let verdict: 'allow' | 'local' | 'other' = 'other';
      try {
        const u = new URL(event.url);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          verdict = hostIsLocal(u.hostname) && !(slot.current?.allowLocal && hostIsLoopback(u.hostname)) ? 'local' : 'allow';
        } else if (event.url === 'about:blank') {
          verdict = 'allow';
        }
      } catch {
        verdict = 'other';
      }
      if (verdict === 'allow') return;
      event.preventDefault();
      if (main && slot.current) slot.current.mainBlocked ??= verdict;
    };
    contents.on('will-navigate', (event) => httpOnly(event, event.isMainFrame !== false));
    contents.on('will-redirect', (event) => httpOnly(event, event.isMainFrame !== false));
    contents.on('will-frame-navigate', (event) => httpOnly(event, event.isMainFrame === true));
    contents.on('will-attach-webview', (event) => event.preventDefault());
    // The pinning proxy's own challenge (a 407 from its address and port) gets its credential; anything else — a site's HTTP auth, any
    // other proxy — is cancelled. The credential is handed out here only: this listener is on the snapshot windows alone.
    contents.on('login', (event, _details, auth, callback) => {
      event.preventDefault();
      const p = proxy;
      if (p && auth?.isProxy === true && auth.host === p.host && auth.port === p.port) callback(p.credentials.username, p.credentials.password);
      else callback();
    });
    contents.on('paint', (_event, _dirty, image) => {
      if (slot.current) slot.lastPaint = image;
    });
    const gone = () => {
      if (slot.dead) return;
      slot.dead = true;
      slot.current?.end(fail('crashed'));
      destroy(slot);
    };
    contents.on('render-process-gone', gone);
    contents.on('unresponsive', gone);
    win.on('closed', () => {
      slot.dead = true;
      remove(slot);
    });
    return slot;
  }

  function remove(slot: Slot): void {
    if (slot.idle) clearTimeout(slot.idle);
    slot.idle = undefined;
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
  }

  function destroy(slot: Slot): void {
    slot.dead = true;
    remove(slot);
    try {
      if (!slot.win.isDestroyed()) slot.win.destroy();
    } catch {
      /* already gone */
    }
  }

  function stopQuietly(slot: Slot): void {
    try {
      if (!slot.dead && !slot.win.isDestroyed()) slot.win.webContents.stop();
    } catch {
      /* gone */
    }
  }

  /** The working set (KB) of every renderer process the slot's page uses: its main frame's and each cross-site frame's. */
  function memoryKb(slot: Slot): number {
    const metrics = electron.app.getAppMetrics?.();
    if (!metrics || slot.dead || slot.win.isDestroyed()) return 0;
    const contents = slot.win.webContents;
    const pids = new Set<number>();
    try {
      pids.add(contents.getOSProcessId());
    } catch {
      /* no process yet */
    }
    try {
      for (const frame of contents.mainFrame?.framesInSubtree ?? []) pids.add(frame.osProcessId);
    } catch {
      /* frames gone */
    }
    let kb = 0;
    for (const m of metrics) if (pids.has(m.pid)) kb += m.memory?.workingSetSize ?? 0;
    return kb;
  }

  function frameRate(slot: Slot, fps: number): void {
    try {
      if (!slot.dead && !slot.win.isDestroyed()) slot.win.webContents.setFrameRate(fps);
    } catch {
      /* not an offscreen window */
    }
  }

  /** An idle window, a new one while fewer than SNAPSHOT_CONCURRENCY exist, or the next one to come free. */
  function acquire(): Promise<Slot | undefined> {
    if (disposed) return Promise.resolve(undefined);
    const idle = slots.find((s) => !s.busy && !s.dead);
    if (idle) {
      if (idle.idle) clearTimeout(idle.idle);
      idle.idle = undefined;
      idle.busy = true;
      return Promise.resolve(idle);
    }
    if (slots.length < SNAPSHOT_CONCURRENCY) {
      const slot = createSlot();
      slot.busy = true;
      return Promise.resolve(slot);
    }
    return new Promise((resolve) => waiters.push(resolve));
  }

  function release(slot: Slot): void {
    slot.current = undefined;
    slot.lastPaint = undefined;
    slot.busy = false;
    if (!slot.dead && !disposed) {
      try {
        const reset = slot.win.webContents.loadURL('about:blank').then(() => undefined, () => undefined);
        slot.reset = reset;
        void reset.then(() => {
          if (slot.reset === reset) slot.reset = undefined;
        });
      } catch {
        /* gone */
      }
      frameRate(slot, IDLE_FPS);
    }
    const next = waiters.shift();
    if (next) {
      if (disposed) {
        next(undefined);
        return;
      }
      if (!slot.dead) {
        slot.busy = true;
        next(slot);
        return;
      }
      const fresh = createSlot();
      fresh.busy = true;
      next(fresh);
      return;
    }
    if (slot.dead) return;
    slot.idle = setTimeout(() => {
      if (!slot.busy) destroy(slot);
    }, idleMs);
    slot.idle.unref?.();
  }

  // ---- a capture ----

  function newCapture(allowLocal: boolean): Capture {
    let settle!: (r: CaptureResult) => void;
    const ended = new Promise<CaptureResult>((resolve) => {
      settle = resolve;
    });
    const cap: Capture = {
      allowLocal, requests: new Set(), dns: new Map(), downloaded: false, ended,
      end(r) {
        if (cap.outcome) return;
        cap.outcome = r;
        settle(r);
      },
    };
    return cap;
  }

  async function run(slot: Slot, cap: Capture, url: string, o2: { timeoutMs: number; signal: AbortSignal }): Promise<CaptureResult> {
    const contents = slot.win.webContents;
    if (slot.reset) {
      await Promise.race([slot.reset, delay(RESET_WAIT_MS, undefined)]);
      slot.reset = undefined;
      if (slot.dead) return cap.outcome ?? fail('crashed');
      if (o2.signal.aborted) return fail('error');
    }
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve('timeout');
      }, o2.timeoutMs);
    });
    const onAbort = () => {
      cap.end(fail('error'));
      stopQuietly(slot);
    };
    o2.signal.addEventListener('abort', onAbort, { once: true });
    // The memory cap: past it the capture fails and the window goes, taking its renderer processes (and their memory) with it.
    const memory = electron.app.getAppMetrics
      ? setInterval(() => {
        if (cap.outcome || slot.dead) return;
        const kb = memoryKb(slot);
        if (kb <= memoryMaxKb) return;
        console.warn(`[page-snapshots] a page used ${Math.round(kb / 1024)} MB: stopped`);
        cap.end(fail('error'));
        destroy(slot);
      }, MEMORY_CHECK_MS)
      : undefined;
    memory?.unref?.();
    frameRate(slot, LOADING_FPS);
    const load = contents.loadURL(url).then(() => 'loaded' as const, (err: unknown) => loadFailed(err, cap));
    try {
      let outcome: CaptureResult | 'loaded' | 'settled' | 'timeout' = await Promise.race([load, cap.ended, timeout]);
      if (outcome === 'loaded') outcome = await Promise.race([delay(settleMs, 'settled' as const), cap.ended, timeout]);
      if (typeof outcome === 'object') {
        stopQuietly(slot);
        return outcome;
      }
      if (outcome === 'timeout') stopQuietly(slot);
      if (slot.dead) return cap.outcome ?? fail('crashed');
      const picture = await pictureOf(slot, timedOut);
      return cap.outcome ?? picture;   // ended meanwhile (a late local response, a crash): no picture is kept
    } finally {
      if (timer) clearTimeout(timer);
      if (memory) clearInterval(memory);
      o2.signal.removeEventListener('abort', onAbort);
    }
  }

  async function loadFailed(err: unknown, cap: Capture): Promise<CaptureResult> {
    if (cap.outcome) return cap.outcome;
    const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : String((err as Error)?.message ?? '');
    if (cap.downloaded) return fail('not-page');
    if (cap.mainBlocked === 'local') return fail('local');
    if (/ERR_ABORTED|ERR_FAILED/.test(code)) {
      // A download aborts the navigation; will-download may land just after the rejection. Electron 44 rejects a navigation that
      // turned into a download with ERR_FAILED (its loadURL's "stopped without finish or fail" fallback), older ones with ERR_ABORTED.
      return Promise.race([cap.ended, delay(DOWNLOAD_GRACE_MS, undefined).then(() => fail(cap.downloaded ? 'not-page' : 'error'))]);
    }
    return fail('error');
  }

  async function pictureOf(slot: Slot, timedOut: boolean): Promise<CaptureResult> {
    let image: NativeImage | undefined;
    try {
      image = await slot.win.webContents.capturePage();
    } catch {
      image = undefined;
    }
    if (!image || image.isEmpty()) image = slot.lastPaint;
    if (!image || image.isEmpty()) return fail(timedOut ? 'timeout' : 'error');
    if (isBlank(image)) return fail('blank');
    const fitted = fit(image);
    let jpeg = fitted.toJPEG(SNAPSHOT_JPEG_QUALITY);
    if (jpeg.length > SNAPSHOT_MAX_BYTES) jpeg = fitted.toJPEG(SNAPSHOT_JPEG_FALLBACK_QUALITY);
    if (jpeg.length === 0 || jpeg.length > SNAPSHOT_MAX_BYTES) return fail('error');
    const size = fitted.getSize();
    return { ok: true, jpeg, width: size.width, height: size.height };
  }

  return {
    async capture(url, co) {
      if (disposed || co.signal.aborted) return fail('error');
      try {
        await sessionReady();
      } catch (err) {
        if (!disposed) console.warn('[page-snapshots] the snapshot proxy could not start', err instanceof Error ? err.message : String(err));
        return fail('error');
      }
      if (disposed || co.signal.aborted) return fail('error');
      const slot = await acquire();
      if (!slot) return fail('error');
      if (co.signal.aborted) {
        release(slot);
        return fail('error');
      }
      const cap = newCapture(co.allowLocal === true);
      slot.current = cap;
      try {
        return await run(slot, cap, url, co);
      } catch {
        return cap.outcome ?? fail('error');
      } finally {
        release(slot);
      }
    },
    owns,
    dispose() {
      if (disposed) return;
      disposed = true;
      electron.app.off('select-client-certificate', onClientCertificate);
      electron.app.off('certificate-error', onCertificateError);
      for (const slot of [...slots]) {
        slot.current?.end(fail('error'));
        destroy(slot);
      }
      for (const w of waiters.splice(0)) w(undefined);
      const p = proxy;
      proxy = undefined;
      void p?.close().catch(() => undefined);
    },
  };
}

/** Nothing painted but one colour (no scripts, so a single-page app is often empty): 16×10 samples within 6 of the first one. */
function isBlank(image: NativeImage): boolean {
  let bitmap: Buffer;
  try {
    bitmap = image.resize({ width: 16, height: 10 }).toBitmap();
  } catch {
    return false;
  }
  if (bitmap.length < 4) return true;
  let deviation = 0;
  for (let i = 0; i < bitmap.length; i++) deviation = Math.max(deviation, Math.abs(bitmap[i]! - bitmap[i % 4]!));
  return deviation < 6;
}

/** The picture at SNAPSHOT_IMAGE's width, its top SNAPSHOT_IMAGE.height (a 1280×800 viewport is exactly 1024×640). */
function fit(image: NativeImage): NativeImage {
  const { width, height } = image.getSize();
  const w = SNAPSHOT_IMAGE.width;
  const h = Math.max(1, Math.round((height * w) / Math.max(1, width)));
  const resized = width === w && height === h ? image : image.resize({ width: w, height: h, quality: 'good' });
  return h > SNAPSHOT_IMAGE.height ? resized.crop({ x: 0, y: 0, width: w, height: SNAPSHOT_IMAGE.height }) : resized;
}
