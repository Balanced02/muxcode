// Page snapshots' policy, queue and cache (src/main/agents/PageSnapshots.ts, ARCHITECTURE §5.8f), against a fake capturer whose captures
// finish when the test says so. No network, no electron. Placeholder hosts only.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PageSnapshots, SNAPSHOT_CACHE_MAX, SNAPSHOT_CONCURRENCY, SNAPSHOT_ID_RE, SNAPSHOT_QUEUE_MAX, SNAPSHOT_TIMEOUT_MS, SNAPSHOT_TTL_MS,
  hostIsLocal, hostIsLoopback, ipIsLocal, snapshotImageUrl, snapshotTestOverride, snapshotUrlPolicy,
  type CaptureResult, type PageCapturer,
} from '../../../../src/main/agents/PageSnapshots';

interface Pending { url: string; o: { timeoutMs: number; allowLocal: boolean; signal: AbortSignal }; resolve(r: CaptureResult): void }

function fakeCapturer() {
  const pending: Pending[] = [];
  const capturer: PageCapturer & { pending: Pending[]; calls: string[] } = {
    pending,
    calls: [],
    capture: vi.fn((url: string, o: Pending['o']) => {
      capturer.calls.push(url);
      return new Promise<CaptureResult>((resolve) => pending.push({ url, o, resolve }));
    }),
    owns: () => false,
    dispose: vi.fn(),
  };
  return capturer;
}
const jpeg = (n = 1000) => Buffer.alloc(n, 7);
const ok = (n?: number): CaptureResult => ({ ok: true, jpeg: jpeg(n), width: 1024, height: 640 });
const tick = () => new Promise((r) => setTimeout(r, 0));

let service: PageSnapshots | undefined;
afterEach(() => {
  service?.dispose();
  service = undefined;
  vi.useRealTimers();
});

function make(o: Partial<ConstructorParameters<typeof PageSnapshots>[0]> = {}) {
  const capturer = fakeCapturer();
  let enabled = true;
  let now = 1_000_000;
  const s = new PageSnapshots({ capturer, enabled: () => enabled, now: () => now, ...o });
  const changed = vi.fn();
  s.on('changed', changed);
  service = s;
  return {
    s, capturer, changed,
    setEnabled: (v: boolean) => { enabled = v; },
    advance: (ms: number) => { now += ms; },
  };
}

describe('snapshotUrlPolicy', () => {
  it('refuses anything but http(s)', () => {
    for (const url of ['file:///etc/hosts', 'data:text/html,<h1>x</h1>', 'javascript:alert(1)', 'chrome://settings', 'devtools://devtools/x',
      'about:blank', 'blob:https://example.com/0000', 'ftp://example.com/f', 'ws://example.com/', 'muxcode-image://snapshot/x.jpg', 'not a url', '']) {
      expect(snapshotUrlPolicy(url, { allowLocal: false }), url).toEqual({ ok: false, reason: 'scheme' });
    }
  });

  it('refuses every host on this Mac or its network, however it is written', () => {
    for (const host of [
      'localhost', '127.0.0.1', '127.1', '2130706433', '0x7f.1', '0177.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '0.0.0.0', '10.0.0.5', '172.16.0.1',
      '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '[fc00::1]', '[fd12::1]', '[fe80::1]', 'printer.local', 'router.lan',
      'intranet', 'x.internal', 'a.home.arpa', 'app.localhost', '[::]', '224.0.0.1', '198.18.0.1', '[64:ff9b::7f00:1]', '[::127.0.0.1]',
      'LOCALHOST', 'localhost.',
    ]) {
      expect(snapshotUrlPolicy(`http://${host}/admin`, { allowLocal: false }), host).toEqual({ ok: false, reason: 'local' });
      expect(snapshotUrlPolicy(`https://${host}:8443/`, { allowLocal: false }), host).toEqual({ ok: false, reason: 'local' });
    }
  });

  it('lets public hosts through, upgrades http to https as the CLI does, and keys without userinfo or fragment', () => {
    for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '100.128.0.1', '[2606:4700::1111]']) {
      expect(snapshotUrlPolicy(`https://${host}/`, { allowLocal: false }).ok, host).toBe(true);
    }
    expect(snapshotUrlPolicy('http://example.org/fees?x=1#top', { allowLocal: false }))
      .toEqual({ ok: true, key: 'http://example.org/fees?x=1', load: 'https://example.org/fees?x=1' });
    expect(snapshotUrlPolicy('https://alex:pw@example.com/a#b', { allowLocal: false }))
      .toEqual({ ok: true, key: 'https://example.com/a', load: 'https://example.com/a' });
  });

  it('the test override lets loopback through (not upgraded), and nothing else local', () => {
    expect(snapshotUrlPolicy('http://127.0.0.1:4173/berths', { allowLocal: true }))
      .toEqual({ ok: true, key: 'http://127.0.0.1:4173/berths', load: 'http://127.0.0.1:4173/berths' });
    for (const host of ['localhost', '127.0.0.2', '[::1]', 'app.localhost']) {
      expect(snapshotUrlPolicy(`http://${host}/`, { allowLocal: true }).ok, host).toBe(true);
    }
    for (const host of ['10.0.0.5', '192.168.1.1', '169.254.169.254', '[fc00::1]', '[fe80::1]', 'printer.local', 'intranet', '[::ffff:127.0.0.1]']) {
      expect(snapshotUrlPolicy(`http://${host}/`, { allowLocal: true }), host).toEqual({ ok: false, reason: 'local' });
    }
    // A public page is still upgraded under the override.
    expect(snapshotUrlPolicy('http://example.com/', { allowLocal: true })).toMatchObject({ load: 'https://example.com/' });
  });

  it('address helpers: DNS answers and connected addresses in every notation', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '::1', '::', 'fe80::1%lo0', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:a00:1', 'fd00::5', 'ff02::1', '2002:c0a8:0101::1']) {
      expect(ipIsLocal(ip), ip).toBe(true);
    }
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946', '2002:5db8:d822::1']) expect(ipIsLocal(ip), ip).toBe(false);
    expect(ipIsLocal('example.com')).toBeUndefined();
    expect(hostIsLocal('example.com')).toBe(false);
    expect(hostIsLoopback('127.9.9.9')).toBe(true);
    expect(hostIsLoopback('::1')).toBe(true);
    expect(hostIsLoopback('10.0.0.1')).toBe(false);
  });

  it('snapshotTestOverride: never packaged; MUXCODE_E2E=1 or NODE_ENV=test; the flag exactly "1"', () => {
    const on = { MUXCODE_SNAPSHOT_ALLOW_LOCAL: '1' };
    expect(snapshotTestOverride({ ...on, MUXCODE_E2E: '1' }, false)).toBe(true);
    expect(snapshotTestOverride({ ...on, NODE_ENV: 'test' }, false)).toBe(true);
    expect(snapshotTestOverride({ ...on, MUXCODE_E2E: '1' }, true)).toBe(false);
    expect(snapshotTestOverride({ ...on, NODE_ENV: 'test', MUXCODE_E2E: '1' }, true)).toBe(false);
    expect(snapshotTestOverride(on, false)).toBe(false);
    expect(snapshotTestOverride({ ...on, NODE_ENV: 'production' }, false)).toBe(false);
    expect(snapshotTestOverride({ ...on, MUXCODE_E2E: 'true' }, false)).toBe(false);
    for (const flag of ['true', 'yes', '0', '', ' 1']) {
      expect(snapshotTestOverride({ MUXCODE_SNAPSHOT_ALLOW_LOCAL: flag, MUXCODE_E2E: '1' }, false), flag).toBe(false);
    }
  });
});

describe('PageSnapshots', () => {
  it('the defaults', () => {
    expect([SNAPSHOT_CACHE_MAX, SNAPSHOT_TTL_MS, SNAPSHOT_TIMEOUT_MS, SNAPSHOT_CONCURRENCY, SNAPSHOT_QUEUE_MAX]).toEqual([40, 600_000, 8_000, 2, 6]);
    expect(snapshotImageUrl('0123abcd0123abcd0123abcd0123abcd')).toBe('muxcode-image://snapshot/0123abcd0123abcd0123abcd0123abcd.jpg');
  });

  it('peek starts nothing; request queues a capture of the https URL and answers loading at once, then ready', async () => {
    const { s, capturer, changed } = make();
    expect(s.peek('http://example.com/berths')).toBeUndefined();
    const first = s.request('http://example.com/berths');
    expect(first.state).toBe('loading');
    expect(first.id).toMatch(SNAPSHOT_ID_RE);
    expect(changed).not.toHaveBeenCalled();
    await tick();
    expect(capturer.calls).toEqual(['https://example.com/berths']);
    expect(capturer.pending[0]!.o).toMatchObject({ timeoutMs: SNAPSHOT_TIMEOUT_MS, allowLocal: false });
    expect(s.request('http://example.com/berths#again')).toEqual({ state: 'loading', id: first.id });   // same key: no second capture
    expect(s.image(first.id!)).toBeUndefined();
    capturer.pending[0]!.resolve(ok(1234));
    await tick();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(s.peek('http://example.com/berths')).toEqual({
      state: 'ready', id: first.id, src: snapshotImageUrl(first.id!), width: 1024, height: 640,
    });
    expect(s.image(first.id!)?.length).toBe(1234);
    expect(s.image('../../etc/passwd')).toBeUndefined();
    expect(s.image(first.id!.toUpperCase())).toBeUndefined();
    expect(capturer.calls).toHaveLength(1);
  });

  it('refusals and a disabled setting never reach the capturer, and are never cached', async () => {
    const { s, capturer, setEnabled } = make();
    expect(s.request('file:///etc/hosts')).toEqual({ state: 'blocked', reason: 'scheme' });
    expect(s.request('http://192.168.1.1/admin')).toEqual({ state: 'blocked', reason: 'local' });
    setEnabled(false);
    expect(s.peek('https://example.com/')).toEqual({ state: 'blocked', reason: 'off' });
    expect(s.request('https://example.com/')).toEqual({ state: 'blocked', reason: 'off' });
    await tick();
    expect(capturer.capture).not.toHaveBeenCalled();
    setEnabled(true);
    expect(s.peek('https://example.com/')).toBeUndefined();
  });

  it('settles failures as their reason, a local answer as blocked, a throw as an error', async () => {
    const { s, capturer, changed } = make();
    const urls = ['https://a.example.com/', 'https://b.example.com/', 'https://c.example.com/', 'https://d.example.com/'];
    for (const u of urls) s.request(u);
    await tick();
    capturer.pending[0]!.resolve({ ok: false, reason: 'timeout' });
    capturer.pending[1]!.resolve({ ok: false, reason: 'local' });
    await tick();
    await tick();
    expect(s.peek(urls[0]!)).toMatchObject({ state: 'failed', reason: 'timeout' });
    expect(s.peek(urls[1]!)).toMatchObject({ state: 'blocked', reason: 'local' });
    capturer.pending[2]!.resolve({ ok: true, jpeg: Buffer.alloc(0), width: 1, height: 1 });   // an empty picture is no picture
    (capturer.capture as ReturnType<typeof vi.fn>).mockImplementationOnce(() => Promise.reject(new Error('boom')));
    capturer.pending[3]!.resolve({ ok: true, jpeg: Buffer.alloc(500 * 1024), width: 1, height: 1 });   // over SNAPSHOT_MAX_BYTES
    await tick();
    await tick();
    expect(s.peek(urls[2]!)).toMatchObject({ state: 'failed', reason: 'error' });
    expect(s.peek(urls[3]!)).toMatchObject({ state: 'failed', reason: 'error' });
    s.request('https://e.example.com/');
    await tick();
    await tick();
    expect(s.peek('https://e.example.com/')).toMatchObject({ state: 'failed', reason: 'error' });
    expect(changed).toHaveBeenCalledTimes(5);
  });

  it(`runs ${SNAPSHOT_CONCURRENCY} at once, first in first out`, async () => {
    const { s, capturer } = make();
    for (const n of [1, 2, 3, 4]) s.request(`https://p${n}.example.com/`);
    await tick();
    expect(capturer.calls).toEqual(['https://p1.example.com/', 'https://p2.example.com/']);
    capturer.pending[1]!.resolve(ok());
    await tick();
    await tick();
    expect(capturer.calls).toEqual(['https://p1.example.com/', 'https://p2.example.com/', 'https://p3.example.com/']);
  });

  it('past the queue the oldest waiting page is skipped, then forgotten so a later request tries again', async () => {
    vi.useFakeTimers();
    const capturer = fakeCapturer();
    let now = 5_000;
    const s = new PageSnapshots({ capturer, enabled: () => true, now: () => now, queueMax: 2, concurrency: 1, skipHoldMs: 1000 });
    service = s;
    const changed = vi.fn();
    s.on('changed', changed);
    s.request('https://run.example.com/');
    s.request('https://w1.example.com/');
    s.request('https://w2.example.com/');
    expect(changed).not.toHaveBeenCalled();
    s.request('https://w3.example.com/');   // w1 is the oldest waiting
    expect(changed).toHaveBeenCalledTimes(1);
    expect(s.peek('https://w1.example.com/')).toMatchObject({ state: 'failed', reason: 'skipped' });
    expect(s.peek('https://w2.example.com/')).toMatchObject({ state: 'loading' });
    now += 1000;
    await vi.advanceTimersByTimeAsync(1000);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(s.peek('https://w1.example.com/')).toBeUndefined();
    const again = s.request('https://w1.example.com/');
    expect(again.state).toBe('loading');
  });

  it(`keeps ${SNAPSHOT_CACHE_MAX} pictures, least recently used out first (with its image); a capture under way is never evicted`, async () => {
    const { s, capturer } = make({ cacheMax: 3, concurrency: 5 });
    const refs = ['a', 'b', 'c'].map((n) => s.request(`https://${n}.example.com/`));
    await tick();
    for (const p of capturer.pending.splice(0)) p.resolve(ok());
    await tick();
    await tick();
    s.peek('https://a.example.com/');                    // a is now the most recently used
    const d = s.request('https://d.example.com/');       // loading: nothing settled yet, so b goes
    expect(s.peek('https://b.example.com/')).toBeUndefined();
    expect(s.image(refs[1]!.id!)).toBeUndefined();
    expect(s.peek('https://a.example.com/')?.state).toBe('ready');
    expect(s.image(refs[0]!.id!)).toBeDefined();
    s.request('https://e.example.com/');
    s.request('https://f.example.com/');
    // Only loading ones and one settled left over the cap: the settled ones go first, loading ones stay.
    expect(s.peek('https://d.example.com/')).toEqual({ state: 'loading', id: d.id });
  });

  it('a picture lives SNAPSHOT_TTL_MS; after that the next request loads the page again with a new id', async () => {
    const { s, capturer, advance } = make();
    const first = s.request('https://example.com/');
    await tick();
    capturer.pending[0]!.resolve(ok());
    await tick();
    await tick();
    advance(SNAPSHOT_TTL_MS - 1);
    expect(s.peek('https://example.com/')?.state).toBe('ready');
    advance(1);
    expect(s.peek('https://example.com/')).toBeUndefined();
    expect(s.image(first.id!)).toBeUndefined();
    const second = s.request('https://example.com/');
    expect(second.id).not.toBe(first.id);
  });

  it('clear() aborts the captures under way and forgets everything; a late result is dropped', async () => {
    const { s, capturer, changed } = make();
    const ready = s.request('https://done.example.com/');
    await tick();
    capturer.pending[0]!.resolve(ok());
    await tick();
    await tick();
    s.request('https://slow.example.com/');
    s.request('https://queued.example.com/');
    s.request('https://queued2.example.com/');
    await tick();
    const running = capturer.pending.slice(1);
    expect(running.map((p) => p.url)).toEqual(['https://slow.example.com/', 'https://queued.example.com/']);
    changed.mockClear();
    s.clear();
    expect(changed).toHaveBeenCalledTimes(1);
    expect(running.every((p) => p.o.signal.aborted)).toBe(true);
    expect(s.peek('https://done.example.com/')).toBeUndefined();
    expect(s.image(ready.id!)).toBeUndefined();
    running[0]!.resolve(ok());
    running[1]!.resolve(ok());
    await tick();
    await tick();
    expect(s.peek('https://slow.example.com/')).toBeUndefined();
    expect(capturer.calls).not.toContain('https://queued2.example.com/');
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('dispose() clears and disposes the capturer; nothing is loaded afterwards', async () => {
    const { s, capturer } = make();
    s.dispose();
    expect(capturer.dispose).toHaveBeenCalledTimes(1);
    expect(s.request('https://example.com/')).toEqual({ state: 'blocked', reason: 'off' });
    await tick();
    expect(capturer.capture).not.toHaveBeenCalled();
    service = undefined;
  });

  it('passes the override on to the capturer', async () => {
    const { s, capturer } = make({ allowLocal: true });
    expect(s.request('http://127.0.0.1:4173/berths').state).toBe('loading');
    await tick();
    expect(capturer.calls).toEqual(['http://127.0.0.1:4173/berths']);
    expect(capturer.pending[0]!.o.allowLocal).toBe(true);
    expect(s.request('http://192.168.1.1/')).toEqual({ state: 'blocked', reason: 'local' });
  });
});
