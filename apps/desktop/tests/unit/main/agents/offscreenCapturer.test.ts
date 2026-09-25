// The locked-down off-screen browser (src/main/agents/offscreenCapturer.ts, ARCHITECTURE §5.8f) against fake Electron objects that record
// every call: the partition and window options, the session's handlers, and whole captures driven through them. No network, no real
// Electron. Placeholder hosts only.
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SNAPSHOT_PARTITION, chromeLikeUserAgent, createOffscreenCapturer, type OffscreenElectron,
} from '../../../../src/main/agents/offscreenCapturer';
import type { CaptureResult, PageCapturer } from '../../../../src/main/agents/PageSnapshots';
import type { SnapshotProxy, SnapshotProxyOptions } from '../../../../src/main/agents/snapshotProxy';

type Listener = (...args: any[]) => any;

class FakeImage {
  constructor(public width: number, public height: number, public bitmap: Buffer = varied(16 * 10 * 4), public jpegSize: (q: number) => number = () => 20_000) {}
  isEmpty() { return this.width === 0 || this.height === 0; }
  getSize() { return { width: this.width, height: this.height }; }
  resize(o: { width: number; height?: number }) { return new FakeImage(o.width, o.height ?? this.height, this.bitmap, this.jpegSize); }
  crop(r: { width: number; height: number }) { return new FakeImage(r.width, r.height, this.bitmap, this.jpegSize); }
  toBitmap() { return this.bitmap; }
  toJPEG(q: number) { return Buffer.alloc(this.jpegSize(q), 1); }
}
function varied(n: number): Buffer {
  const b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = (i * 37) % 256;
  return b;
}
const EMPTY = new FakeImage(0, 0);

let nextId = 100;
class FakeWebContents extends EventEmitter {
  id = nextId++;
  audioMuted = false;
  frameRates: number[] = [];
  stops = 0;
  openHandler?: Listener;
  loads: string[] = [];
  /** What loadURL does for a page; default: request the main frame through the session and resolve. */
  onLoad?: (url: string, wc: FakeWebContents) => Promise<void>;
  image: FakeImage = new FakeImage(1280, 800);
  /** The renderer process of the page, and those of its frames (cross-site frames have their own). */
  osPid = 0;
  framePids: number[] = [];
  constructor(public ses: FakeSession) { super(); }
  getOSProcessId() { return this.osPid; }
  get mainFrame() { return { framesInSubtree: this.framePids.map((osProcessId) => ({ osProcessId })) }; }
  setAudioMuted(v: boolean) { this.audioMuted = v; }
  setWindowOpenHandler(h: Listener) { this.openHandler = h; }
  setFrameRate(n: number) { this.frameRates.push(n); }
  stop() { this.stops++; }
  async capturePage() { return this.image; }
  loadURL(url: string): Promise<void> {
    this.loads.push(url);
    if (url === 'about:blank') return Promise.resolve();
    if (this.onLoad) return this.onLoad(url, this);
    return this.ses.mainFrame(this, url);
  }
}

class FakeWindow extends EventEmitter {
  static all: FakeWindow[] = [];
  webContents: FakeWebContents;
  destroyed = false;
  constructor(public options: any) {
    super();
    this.webContents = new FakeWebContents(options.webPreferences.session);
    FakeWindow.all.push(this);
    for (const hook of FakeWindow.onCreate) hook(this);
  }
  static onCreate: ((w: FakeWindow) => void)[] = [];
  isDestroyed() { return this.destroyed; }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
}

class FakeSession extends EventEmitter {
  userAgent = '';
  spell?: boolean;
  proxy?: unknown;
  permissionRequest?: Listener;
  permissionCheck?: Listener;
  devicePermission?: Listener;
  requestId = 1;
  web: Record<string, Listener> = {};
  webRequest = {
    onBeforeRequest: (l: Listener) => { this.web.beforeRequest = l; },
    onBeforeSendHeaders: (l: Listener) => { this.web.beforeSendHeaders = l; },
    onHeadersReceived: (l: Listener) => { this.web.headersReceived = l; },
    onBeforeRedirect: (l: Listener) => { this.web.beforeRedirect = l; },
    onResponseStarted: (l: Listener) => { this.web.responseStarted = l; },
  };
  setUserAgent(ua: string) { this.userAgent = ua; }
  setPermissionRequestHandler(h: Listener) { this.permissionRequest = h; }
  setPermissionCheckHandler(h: Listener) { this.permissionCheck = h; }
  setDevicePermissionHandler(h: Listener) { this.devicePermission = h; }
  setSpellCheckerEnabled(v: boolean) { this.spell = v; }
  async setProxy(p: unknown) { this.proxy = p; }
  /** One request through onBeforeRequest: resolves with what the callback said. */
  request(wc: { id: number } | undefined, url: string, resourceType = 'image'): Promise<{ cancel?: boolean; id: number }> {
    const id = this.requestId++;
    return new Promise((resolve) => this.web.beforeRequest!({ id, url, method: 'GET', webContentsId: wc?.id, resourceType, referrer: '', timestamp: 0, uploadData: [] },
      (r: { cancel?: boolean }) => resolve({ ...r, id })));
  }
  /** The main frame of a load: cancelled → the load rejects as Chromium's does. */
  async mainFrame(wc: FakeWebContents, url: string): Promise<void> {
    const r = await this.request(wc, url, 'mainFrame');
    if (r.cancel) throw Object.assign(new Error(`ERR_BLOCKED_BY_CLIENT (-20) loading '${url}'`), { code: 'ERR_BLOCKED_BY_CLIENT', errno: -20 });
  }
}

function fakeElectron() {
  FakeWindow.all = [];
  FakeWindow.onCreate = [];
  const sessions: { partition: string; opts: unknown; ses: FakeSession }[] = [];
  const app = new EventEmitter();
  const electron = {
    BrowserWindow: FakeWindow,
    session: {
      fromPartition: (partition: string, opts: unknown) => {
        const ses = new FakeSession();
        sessions.push({ partition, opts, ses });
        return ses;
      },
    },
    app,
  };
  return { electron: electron as unknown as OffscreenElectron, sessions, app };
}

const publicDns = async (host: string) => (host.endsWith('.example.com') || host === 'example.com' ? ['93.184.216.34'] : ['203.0.113.9']);
const opts = (o: Partial<{ timeoutMs: number; allowLocal: boolean; signal: AbortSignal }> = {}) =>
  ({ timeoutMs: 2_000, allowLocal: false, signal: new AbortController().signal, ...o });

/** A stand-in for the pinning proxy (snapshotProxy.test.ts runs the real one): records its options and whether it was closed. */
interface FakeProxy extends SnapshotProxy { options: SnapshotProxyOptions; closed: number }
function fakeProxyStarter(fail = 0) {
  const started: FakeProxy[] = [];
  let failures = fail;
  const start = vi.fn(async (options: SnapshotProxyOptions): Promise<SnapshotProxy> => {
    if (failures > 0) {
      failures--;
      throw new Error('EADDRINUSE');
    }
    const p: FakeProxy = {
      host: '127.0.0.1', port: 4999 + started.length, credentials: { username: 'muxcode-snapshots', password: `secret-${started.length}` },
      options, closed: 0, close: async () => { p.closed++; },
    };
    started.push(p);
    return p;
  });
  return { start, started };
}

let capturer: PageCapturer | undefined;
afterEach(() => {
  capturer?.dispose();
  capturer = undefined;
  vi.useRealTimers();
});

function make(o: Partial<Parameters<typeof createOffscreenCapturer>[1]> = {}) {
  const f = fakeElectron();
  const proxies = fakeProxyStarter();
  const c = createOffscreenCapturer(f.electron, { userAgent: 'UA', lookup: publicDns, settleMs: 0, idleMs: 60_000, startProxy: proxies.start, ...o });
  capturer = c;
  const ses = () => f.sessions[0]!.ses;
  return { ...f, c, ses, proxies };
}

describe('chromeLikeUserAgent', () => {
  it('drops the Electron and app tokens and keeps Chrome', () => {
    const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) MuxCode/0.1.0 Chrome/140.0.7339.41 Electron/44.0.0 Safari/537.36';
    expect(chromeLikeUserAgent(ua)).toBe('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.7339.41 Safari/537.36');
    expect(chromeLikeUserAgent('X muxcode/0.1.0 Chrome/1 Electron/2')).toBe('X Chrome/1');
  });
});

describe('the session and the window', () => {
  it('an in-memory partition with the cache off, every permission denied, only the pinning proxy out, created on the first capture', async () => {
    const { c, sessions, ses, proxies } = make();
    expect(sessions).toHaveLength(0);
    expect(proxies.start).not.toHaveBeenCalled();
    expect(await c.capture('https://example.com/', opts())).toMatchObject({ ok: true });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.partition).toBe(SNAPSHOT_PARTITION);
    expect(sessions[0]!.partition.startsWith('persist:')).toBe(false);
    expect(sessions[0]!.opts).toEqual({ cache: false });
    const s = ses();
    expect(s.userAgent).toBe('UA');
    expect(s.spell).toBe(false);
    // Every connection through the proxy, loopback too (`<-loopback>` drops Chromium's implicit direct route to it).
    expect(s.proxy).toEqual({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:4999', proxyBypassRules: '<-loopback>' });
    await c.capture('https://example.org/', opts());
    expect(proxies.start).toHaveBeenCalledTimes(1);
    for (const p of ['camera', 'microphone', 'media', 'notifications', 'clipboard-read', 'geolocation', 'midi', 'midiSysex', 'fullscreen', 'openExternal']) {
      const cb = vi.fn();
      s.permissionRequest!({}, p, cb, {});
      expect(cb, p).toHaveBeenCalledWith(false);
      expect(s.permissionCheck!({}, p, 'https://example.com', {}), p).toBe(false);
    }
    expect(s.devicePermission!({ deviceType: 'usb' })).toBe(false);
  });

  it('the window: offscreen at scale 1, JavaScript off, sandboxed, no node, no preload, nothing extra', async () => {
    const { c, ses } = make();
    await c.capture('https://example.com/', opts());
    const w = FakeWindow.all[0]!;
    expect(w.options).toMatchObject({ show: false, width: 1280, height: 800, useContentSize: true, frame: false, focusable: false, skipTaskbar: true, paintWhenInitiallyHidden: true });
    const wp = w.options.webPreferences;
    expect(wp).toMatchObject({
      offscreen: { deviceScaleFactor: 1 }, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
      webSecurity: true, allowRunningInsecureContent: false, webgl: false, plugins: false, experimentalFeatures: false, devTools: false,
      spellcheck: false, disableDialogs: true, navigateOnDragDrop: false,
    });
    expect(wp.session).toBe(ses());
    expect('preload' in wp).toBe(false);
    expect('partition' in wp).toBe(false);
    const wc = w.webContents;
    expect(wc.audioMuted).toBe(true);
    expect(wc.openHandler!({ url: 'https://example.com/popup' })).toEqual({ action: 'deny' });
    expect(c.owns(wc)).toBe(true);
    expect(c.owns({ id: -1 })).toBe(false);
  });

  it('navigations: only http(s) to public hosts; webviews refused; a site\'s HTTP auth cancelled', async () => {
    const { c } = make();
    await c.capture('https://example.com/', opts());
    const wc = FakeWindow.all[0]!.webContents;
    const nav = (event: string, url: string, isMainFrame = true) => {
      const e = { url, isMainFrame, preventDefault: vi.fn() };
      wc.emit(event, e);
      return e.preventDefault.mock.calls.length > 0;
    };
    for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
      for (const url of ['file:///etc/hosts', 'chrome://settings', 'javascript:alert(1)', 'devtools://x', 'http://192.168.1.1/', 'http://localhost:3000/']) {
        expect(nav(event, url), `${event} ${url}`).toBe(true);
      }
      expect(nav(event, 'https://example.org/next'), event).toBe(false);
    }
    const webview = { preventDefault: vi.fn() };
    wc.emit('will-attach-webview', webview, {}, {});
    expect(webview.preventDefault).toHaveBeenCalled();
    const login = { preventDefault: vi.fn() };
    const callback = vi.fn();
    wc.emit('login', login, {}, { isProxy: false, scheme: 'basic', host: 'example.com', port: 443, realm: 'Harbor' }, callback);
    expect(login.preventDefault).toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith();
  });

  it('the pinning proxy\'s challenge, and only that, gets its credential; nothing else is ever handed it', async () => {
    const { c, app, proxies } = make();
    await c.capture('https://example.com/', opts());
    const wc = FakeWindow.all[0]!.webContents;
    const p = proxies.started[0]!;
    const answer = (auth: unknown, contents: EventEmitter = wc) => {
      const event = { preventDefault: vi.fn() };
      const callback = vi.fn();
      contents.emit('login', event, { url: 'https://example.com/' }, auth, callback);
      return { prevented: event.preventDefault.mock.calls.length > 0, args: callback.mock.calls };
    };
    const proxyAuth = { isProxy: true, scheme: 'basic', host: p.host, port: p.port, realm: 'muxcode-page-snapshots' };
    expect(answer(proxyAuth)).toEqual({ prevented: true, args: [['muxcode-snapshots', 'secret-0']] });
    // Another proxy, another port, a site asking (even one on the proxy's address): cancelled.
    for (const auth of [
      { ...proxyAuth, host: 'proxy.example.com' }, { ...proxyAuth, port: p.port + 1 }, { ...proxyAuth, isProxy: false }, {}, undefined,
    ]) expect(answer(auth), JSON.stringify(auth)).toEqual({ prevented: true, args: [[]] });
    // The capturer answers on its own windows only: it has no app-wide 'login' listener, so another window's challenge is not its.
    expect(app.listenerCount('login')).toBe(0);
    const stranger = new EventEmitter();
    expect(answer(proxyAuth, stranger)).toEqual({ prevented: false, args: [] });
  });

  it('never chooses a client certificate for a snapshot page (and leaves the app\'s own windows alone)', async () => {
    const { c, app } = make();
    await c.capture('https://example.com/', opts());
    const wc = FakeWindow.all[0]!.webContents;
    const event = { preventDefault: vi.fn() };
    const cb = vi.fn();
    app.emit('select-client-certificate', event, wc, 'https://example.com', [{ subjectName: 'alex' }], cb);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(cb).toHaveBeenCalledWith();
    const other = { preventDefault: vi.fn() };
    const otherCb = vi.fn();
    app.emit('select-client-certificate', other, { id: 1 }, 'https://example.com', [], otherCb);
    expect(other.preventDefault).not.toHaveBeenCalled();
    expect(otherCb).not.toHaveBeenCalled();
    c.dispose();
    expect(app.listenerCount('select-client-certificate')).toBe(0);
  });

  it('never trusts a certificate that does not verify for a snapshot page (and leaves the app\'s own windows alone)', async () => {
    const { c, app } = make();
    await c.capture('https://example.com/', opts());
    const wc = FakeWindow.all[0]!.webContents;
    const event = { preventDefault: vi.fn() };
    const trust = vi.fn();
    app.emit('certificate-error', event, wc, 'https://example.com', 'net::ERR_CERT_AUTHORITY_INVALID', {}, trust, true);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(trust).toHaveBeenCalledWith(false);
    const other = { preventDefault: vi.fn() };
    const otherTrust = vi.fn();
    app.emit('certificate-error', other, { id: 1 }, 'https://example.com', 'net::ERR_CERT_DATE_INVALID', {}, otherTrust, true);
    expect(other.preventDefault).not.toHaveBeenCalled();
    expect(otherTrust).not.toHaveBeenCalled();
    c.dispose();
    expect(app.listenerCount('certificate-error')).toBe(0);
  });
});

describe('requests', () => {
  it('cancels other schemes, local hosts and names that resolve locally or not at all; allows public ones and data: images', async () => {
    const dns = vi.fn(async (host: string) => {
      if (host === 'rebind.example.com') return ['127.0.0.1'];
      if (host === 'lan.example.com') return ['93.184.216.34', '10.1.2.3'];
      if (host === 'gone.example.com') throw new Error('ENOTFOUND');
      if (host === 'slow.example.com') return new Promise<string[]>(() => undefined);
      return ['93.184.216.34'];
    });
    const { c, ses } = make({ lookup: dns, dnsTimeoutMs: 50 });
    let results: Record<string, boolean> = {};
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        const s = wc.ses;
        const check = async (u: string, type = 'image') => { results[`${type} ${u}`] = !(await s.request(wc, u, type)).cancel; };
        await check('file:///etc/passwd');
        await check('chrome://gpu');
        await check('javascript:alert(1)');
        await check('blob:https://example.com/x');
        await check('muxcode-image://snapshot/0.jpg');
        await check('ws://example.com/');
        await check('about:srcdoc');
        await check('data:image/png;base64,AAAA');
        await check('data:text/html,<p>x</p>', 'mainFrame');
        await check('http://127.0.0.1/p.png');
        await check('http://192.168.1.1/p.png');
        await check('http://[fe80::1]/p.png');
        await check('http://printer.local/p.png');
        await check('https://rebind.example.com/p.png');
        await check('https://lan.example.com/p.png');
        await check('https://gone.example.com/p.png');
        await check('https://slow.example.com/p.png');
        await check('https://cdn.example.com/style.css', 'stylesheet');
        await check('https://93.184.216.34/p.png');
        return s.mainFrame(wc, url);
      };
    });
    expect(await c.capture('https://example.com/', opts())).toMatchObject({ ok: true });
    expect(results).toEqual({
      'image file:///etc/passwd': false, 'image chrome://gpu': false, 'image javascript:alert(1)': false, 'image blob:https://example.com/x': false,
      'image muxcode-image://snapshot/0.jpg': false, 'image ws://example.com/': false, 'image about:srcdoc': false,
      'image data:image/png;base64,AAAA': true, 'mainFrame data:text/html,<p>x</p>': false,
      'image http://127.0.0.1/p.png': false, 'image http://192.168.1.1/p.png': false, 'image http://[fe80::1]/p.png': false,
      'image http://printer.local/p.png': false, 'image https://rebind.example.com/p.png': false, 'image https://lan.example.com/p.png': false,
      'image https://gone.example.com/p.png': false, 'image https://slow.example.com/p.png': false,
      'stylesheet https://cdn.example.com/style.css': true, 'image https://93.184.216.34/p.png': true,
    });
    // One DNS question per host per capture.
    expect(dns.mock.calls.filter(([h]) => h === 'example.com')).toHaveLength(1);
    // A request of no snapshot window is judged too (no override).
    expect((await ses().request(undefined, 'http://127.0.0.1/')).cancel).toBe(true);
    results = {};
  });

  it('a page whose main frame is local (by name, by DNS answer) ends as local; a DNS failure as an error', async () => {
    const { c } = make({ lookup: async (h) => (h === 'rebind.example.com' ? ['10.1.2.3'] : h === 'gone.example.com' ? [] : ['93.184.216.34']) });
    expect(await c.capture('https://rebind.example.com/', opts())).toEqual({ ok: false, reason: 'local' });
    expect(await c.capture('http://192.168.1.1/admin', opts())).toEqual({ ok: false, reason: 'local' });
    expect(await c.capture('https://gone.example.com/', opts())).toEqual({ ok: false, reason: 'error' });
  });

  it('the override lets loopback through, and nothing else local', async () => {
    const { c } = make({ lookup: async (h) => (h === 'localhost' ? ['127.0.0.1', '::1'] : h === 'lan.example.com' ? ['192.168.1.9'] : ['93.184.216.34']) });
    expect(await c.capture('http://127.0.0.1:4173/berths', opts({ allowLocal: true }))).toMatchObject({ ok: true });
    expect(await c.capture('http://localhost:4173/berths', opts({ allowLocal: true }))).toMatchObject({ ok: true });
    expect(await c.capture('http://192.168.1.1/', opts({ allowLocal: true }))).toEqual({ ok: false, reason: 'local' });
    expect(await c.capture('https://lan.example.com/', opts({ allowLocal: true }))).toEqual({ ok: false, reason: 'local' });
    expect(await c.capture('http://127.0.0.1:4173/berths', opts({ allowLocal: false }))).toEqual({ ok: false, reason: 'local' });
  });

  it('strips Cookie and Authorization going out and Set-Cookie coming in, in any case', async () => {
    const { c, ses } = make();
    await c.capture('https://example.com/', opts());
    const out = vi.fn();
    ses().web.beforeSendHeaders!({ requestHeaders: { Cookie: 'a=1', authorization: 'Basic x', 'User-Agent': 'UA', Accept: '*/*' } }, out);
    expect(out).toHaveBeenCalledWith({ requestHeaders: { 'User-Agent': 'UA', Accept: '*/*' } });
    const inn = vi.fn();
    ses().web.headersReceived!({ responseHeaders: { 'Set-Cookie': ['a=1'], 'set-cookie': ['b=2'], 'SET-COOKIE': ['c'], 'Content-Type': ['text/html'] } }, inn);
    expect(inn).toHaveBeenCalledWith({ responseHeaders: { 'Content-Type': ['text/html'] } });
  });

  it('a response that reached a local address directly (not through the proxy) ends the capture as local, and no picture is kept', async () => {
    const { c } = make();
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        const r = await wc.ses.request(wc, url, 'mainFrame');
        wc.ses.web.responseStarted!({ id: r.id, url, webContentsId: wc.id, resourceType: 'mainFrame', ip: '192.168.1.20', statusCode: 200 });
      };
    });
    expect(await c.capture('https://rebind.example.com/', opts())).toEqual({ ok: false, reason: 'local' });
    expect(FakeWindow.all[0]!.webContents.stops).toBeGreaterThan(0);
  });

  it('a redirect answered from a local address is local too; a public one is fine', async () => {
    const { c } = make();
    let ip = '10.0.0.8';
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        const r = await wc.ses.request(wc, url, 'mainFrame');
        wc.ses.web.beforeRedirect!({ id: r.id, url, webContentsId: wc.id, resourceType: 'mainFrame', ip, redirectURL: 'https://example.org/', statusCode: 301 });
      };
    });
    expect(await c.capture('https://example.com/', opts())).toEqual({ ok: false, reason: 'local' });
    ip = '93.184.216.34';
    expect(await c.capture('https://example.com/', opts())).toMatchObject({ ok: true });
  });
});

describe('the pinning proxy (snapshotProxy.ts)', () => {
  it('no page loads until the proxy is set; a proxy that cannot start fails the capture, and the next one tries again', async () => {
    const f = fakeElectron();
    const proxies = fakeProxyStarter(1);
    const c = createOffscreenCapturer(f.electron, { userAgent: 'UA', lookup: publicDns, settleMs: 0, startProxy: proxies.start });
    capturer = c;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await c.capture('https://example.com/', opts())).toEqual({ ok: false, reason: 'error' });
    expect(FakeWindow.all).toHaveLength(0);   // nothing was loaded without the proxy
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    expect(await c.capture('https://example.com/', opts())).toMatchObject({ ok: true });
    expect(proxies.start).toHaveBeenCalledTimes(2);
    expect(f.sessions[0]!.ses.proxy).toMatchObject({ proxyRules: 'http://127.0.0.1:4999' });
  });

  it('the proxy refusing the page\'s own host (a DNS answer that changed: rebinding) ends the capture as local; a subresource\'s refusal does not', async () => {
    const { c, proxies } = make();
    let refuse = 'rebind.example.com';
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        const r = await wc.ses.request(wc, url, 'mainFrame');
        if (r.cancel) throw new Error('ERR_BLOCKED_BY_CLIENT');
        // The page passed the early DNS check; at connect time the proxy resolves the name again and refuses it.
        proxies.started[0]!.options.onRefused!(refuse);
        await new Promise((resolve) => setTimeout(resolve, 5));
      };
    });
    expect(await c.capture('https://rebind.example.com/', opts())).toEqual({ ok: false, reason: 'local' });
    expect(FakeWindow.all[0]!.webContents.stops).toBeGreaterThan(0);
    refuse = 'tracker.example.org';
    expect(await c.capture('https://rebind.example.com/', opts())).toMatchObject({ ok: true });
  });

  it('the proxy allows loopback only while a capture runs under the override', async () => {
    const { c, proxies } = make();
    let during: boolean[] = [];
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        during.push(proxies.started[0]!.options.allowLoopback());
        return wc.ses.mainFrame(wc, url);
      };
    });
    await c.capture('https://example.com/', opts());
    await c.capture('http://127.0.0.1:4173/', opts({ allowLocal: true }));
    expect(during).toEqual([false, true]);
    expect(proxies.started[0]!.options.allowLoopback()).toBe(false);   // between captures
    during = [];
  });

  it('a response from the proxy\'s own address is the proxy\'s (it checked the site); dispose closes the proxy', async () => {
    const { c, proxies } = make();
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        const r = await wc.ses.request(wc, url, 'mainFrame');
        wc.ses.web.responseStarted!({ id: r.id, url, webContentsId: wc.id, resourceType: 'mainFrame', ip: '127.0.0.1', statusCode: 200 });
      };
    });
    expect(await c.capture('https://example.com/', opts())).toMatchObject({ ok: true });
    c.dispose();
    capturer = undefined;
    expect(proxies.started[0]!.closed).toBe(1);
  });
});

describe('captures', () => {
  it('a picture: 1024×640 JPEG at quality 72, re-encoded at 50 when too big, refused when still too big', async () => {
    const { c } = make();
    const r = await c.capture('https://example.com/', opts()) as Extract<CaptureResult, { ok: true }>;
    expect(r).toMatchObject({ ok: true, width: 1024, height: 640 });
    expect(r.jpeg.length).toBe(20_000);
    const wc = FakeWindow.all[0]!.webContents;
    expect(wc.loads).toEqual(['https://example.com/', 'about:blank']);   // the window is left on a blank page
    expect(wc.frameRates).toEqual([10, 1]);

    const qualities: number[] = [];
    wc.image = new FakeImage(1280, 800, varied(640), (q) => { qualities.push(q); return q > 60 ? 500_000 : 300_000; });
    expect(await c.capture('https://example.com/big', opts())).toMatchObject({ ok: true });
    expect(qualities).toEqual([72, 50]);
    wc.image = new FakeImage(1280, 800, varied(640), () => 500_000);
    expect(await c.capture('https://example.com/huge', opts())).toEqual({ ok: false, reason: 'error' });
    // A tall page is cut to its top.
    wc.image = new FakeImage(1280, 4000);
    expect(await c.capture('https://example.com/tall', opts())).toMatchObject({ ok: true, width: 1024, height: 640 });
  });

  it('one colour only (nothing painted without scripts) is blank', async () => {
    const { c } = make();
    FakeWindow.onCreate.push((w) => { w.webContents.image = new FakeImage(1280, 800, Buffer.alloc(640, 250)); });
    expect(await c.capture('https://example.com/app', opts())).toEqual({ ok: false, reason: 'blank' });
  });

  it('the timeout stops the page and keeps what painted; nothing painted is a timeout', async () => {
    const { c } = make();
    FakeWindow.onCreate.push((w) => { w.webContents.onLoad = () => new Promise(() => undefined); });
    const partial = await c.capture('https://slow.example.com/', opts({ timeoutMs: 30 }));
    expect(partial).toMatchObject({ ok: true });
    const wc = FakeWindow.all[0]!.webContents;
    expect(wc.stops).toBeGreaterThan(0);
    wc.image = EMPTY;
    expect(await c.capture('https://slow.example.com/', opts({ timeoutMs: 30 }))).toEqual({ ok: false, reason: 'timeout' });
    // capturePage empty under offscreen rendering: the last full frame painted is the picture.
    wc.onLoad = async (url, contents) => {
      contents.emit('paint', {}, {}, new FakeImage(1280, 800));
      await contents.ses.mainFrame(contents, url);
    };
    expect(await c.capture('https://example.com/', opts())).toMatchObject({ ok: true });
  });

  it('a download is not a page', async () => {
    const { c } = make();
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        await wc.ses.request(wc, url, 'mainFrame');
        const item = { cancel: vi.fn() };
        const e = { preventDefault: vi.fn() };
        wc.ses.emit('will-download', e, item, wc);
        expect(e.preventDefault).toHaveBeenCalled();
        expect(item.cancel).toHaveBeenCalled();
        throw Object.assign(new Error('ERR_ABORTED (-3)'), { code: 'ERR_ABORTED' });
      };
    });
    expect(await c.capture('https://example.com/rates.pdf', opts())).toEqual({ ok: false, reason: 'not-page' });
  });

  it('a download that Electron rejects as ERR_FAILED (a navigation that stopped without finish or fail) is not a page either', async () => {
    const { c } = make();
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        await wc.ses.request(wc, url, 'mainFrame');
        // Electron 44: the rejection comes first, will-download just after it.
        setTimeout(() => wc.ses.emit('will-download', { preventDefault: vi.fn() }, { cancel: vi.fn() }, wc), 20);
        throw Object.assign(new Error('ERR_FAILED (-2)'), { code: 'ERR_FAILED' });
      };
    });
    expect(await c.capture('https://example.com/rates.pdf', opts())).toEqual({ ok: false, reason: 'not-page' });
  });

  it('a reused window finishes its reset to about:blank before the next page loads (its finish must not settle the next load)', async () => {
    const { c } = make();
    let finishReset: (() => void) | undefined;
    FakeWindow.onCreate.push((w) => {
      const wc = w.webContents;
      const original = wc.loadURL.bind(wc);
      wc.loadURL = (url: string) => {
        if (url !== 'about:blank') return original(url);
        wc.loads.push(url);
        return new Promise<void>((resolve) => { finishReset = resolve; });
      };
    });
    expect(await c.capture('https://a.example.com/', opts())).toMatchObject({ ok: true });
    const wc = FakeWindow.all[0]!.webContents;
    expect(wc.loads).toEqual(['https://a.example.com/', 'about:blank']);
    const next = c.capture('https://b.example.com/', opts());
    await new Promise((r) => setTimeout(r, 20));
    expect(wc.loads).toEqual(['https://a.example.com/', 'about:blank']);   // still waiting for the reset
    finishReset!();
    expect(await next).toMatchObject({ ok: true });
    expect(wc.loads.slice(0, 3)).toEqual(['https://a.example.com/', 'about:blank', 'https://b.example.com/']);
  });

  it('a PDF as the page is not a page: its response is cancelled from the headers, and an HTML one goes on', async () => {
    const { c } = make();
    const answered: { cancel?: boolean; responseHeaders?: Record<string, string[]> }[] = [];
    let type = 'application/pdf';
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = async (url, wc) => {
        const r = await wc.ses.request(wc, url, 'mainFrame');
        const answer = await new Promise<{ cancel?: boolean }>((resolve) => wc.ses.web.headersReceived!({
          id: r.id, url, resourceType: 'mainFrame', webContentsId: wc.id, statusCode: 200,
          responseHeaders: { 'Content-Type': [`${type}; charset=binary`], 'Set-Cookie': ['a=1'] },
        }, (x: { cancel?: boolean }) => { answered.push(x); resolve(x); }));
        if (answer.cancel) throw Object.assign(new Error('ERR_BLOCKED_BY_CLIENT (-20)'), { code: 'ERR_BLOCKED_BY_CLIENT' });
      };
    });
    expect(await c.capture('https://example.com/rates', opts())).toEqual({ ok: false, reason: 'not-page' });
    expect(answered[0]).toEqual({ cancel: true });
    type = 'text/html';
    expect(await c.capture('https://example.com/rates', opts())).toMatchObject({ ok: true });
    expect(answered[1]).toEqual({ responseHeaders: { 'Content-Type': ['text/html; charset=binary'] } });
  });

  it('a page whose renderers together pass the memory cap is stopped as an error and its window destroyed', async () => {
    const { c, app } = make({ memoryMaxKb: 1_000 });
    // The page's process and a cross-site frame's count; the app's own renderer (pid 7) does not.
    const used = new Map<number, number>([[41, 600], [42, 300], [7, 5_000_000]]);
    (app as unknown as { getAppMetrics(): unknown }).getAppMetrics = () => [...used].map(([pid, kb]) => ({ pid, type: 'Tab', memory: { workingSetSize: kb } }));
    FakeWindow.onCreate.push((w) => {
      w.webContents.osPid = 41;
      w.webContents.framePids = [41, 42];
      w.webContents.onLoad = () => new Promise(() => undefined);
    });
    // Under the cap: the page runs to its timeout and what painted is the picture.
    expect(await c.capture('https://example.com/', opts({ timeoutMs: 600 }))).toMatchObject({ ok: true });
    expect(FakeWindow.all[0]!.destroyed).toBe(false);
    // Over it (the cross-site frame inflates): stopped well before the timeout, the window and its processes gone.
    used.set(42, 500);
    const t0 = Date.now();
    expect(await c.capture('https://example.com/bomb', opts({ timeoutMs: 5_000 }))).toEqual({ ok: false, reason: 'error' });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(FakeWindow.all[0]!.destroyed).toBe(true);
    expect(c.owns(FakeWindow.all[0]!.webContents)).toBe(false);
    // The next capture gets a new window.
    used.set(42, 100);
    expect(await c.capture('https://example.com/', opts({ timeoutMs: 400 }))).toMatchObject({ ok: true });
    expect(FakeWindow.all).toHaveLength(2);
  });

  it('a crash ends the capture and destroys the window; the next capture builds a new one', async () => {
    const { c } = make();
    FakeWindow.onCreate.push((w) => {
      if (FakeWindow.all.length > 1) return;
      w.webContents.onLoad = async (_url, wc) => {
        wc.emit('render-process-gone', {}, { reason: 'crashed' });
        await new Promise(() => undefined);
      };
    });
    expect(await c.capture('https://example.com/', opts())).toEqual({ ok: false, reason: 'crashed' });
    expect(FakeWindow.all[0]!.destroyed).toBe(true);
    expect(c.owns(FakeWindow.all[0]!.webContents)).toBe(false);
    expect(await c.capture('https://example.com/', opts())).toMatchObject({ ok: true });
    expect(FakeWindow.all).toHaveLength(2);
  });

  it('an aborted capture stops at once as an error', async () => {
    const { c } = make();
    FakeWindow.onCreate.push((w) => { w.webContents.onLoad = () => new Promise(() => undefined); });
    const ctl = new AbortController();
    const pending = c.capture('https://example.com/', opts({ signal: ctl.signal, timeoutMs: 10_000 }));
    await new Promise((r) => setTimeout(r, 5));
    ctl.abort();
    expect(await pending).toEqual({ ok: false, reason: 'error' });
  });

  it('at most two windows, reused; an idle one is destroyed; dispose destroys every one', async () => {
    vi.useFakeTimers();
    const { c } = make({ idleMs: 1000 });
    const holds: (() => void)[] = [];
    FakeWindow.onCreate.push((w) => {
      w.webContents.onLoad = (url, wc) => new Promise<void>((resolve) => holds.push(() => { void wc.ses.mainFrame(wc, url).then(resolve); }));
    });
    const a = c.capture('https://a.example.com/', opts({ timeoutMs: 60_000 }));
    const b = c.capture('https://b.example.com/', opts({ timeoutMs: 60_000 }));
    const third = c.capture('https://c.example.com/', opts({ timeoutMs: 60_000 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWindow.all).toHaveLength(2);
    expect(holds).toHaveLength(2);
    holds[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(await a).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(holds).toHaveLength(3);          // the third capture took the first window
    expect(FakeWindow.all).toHaveLength(2);
    holds[1]!();
    holds[2]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(await b).toMatchObject({ ok: true });
    expect(await third).toMatchObject({ ok: true });
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeWindow.all.every((w) => !w.destroyed)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWindow.all.every((w) => w.destroyed)).toBe(true);
    // A new capture makes a new window; dispose destroys it.
    const d = c.capture('https://d.example.com/', opts({ timeoutMs: 60_000 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWindow.all).toHaveLength(3);
    c.dispose();
    expect(FakeWindow.all[2]!.destroyed).toBe(true);
    expect(await d).toEqual({ ok: false, reason: 'error' });
    expect(await c.capture('https://e.example.com/', opts())).toEqual({ ok: false, reason: 'error' });
  });
});
