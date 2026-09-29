// Per-window release (ARCHITECTURE §5.10): only a page that really went away releases its terminals and git watches. The event sequences
// below are the ones Electron 44 emits (checked against the real binary): a navigation will-navigate cancels still emits
// did-start-navigation first, and the page stays.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { ERR_ABORTED, trackPageLifecycle, type PageGoneReason } from '../../../src/main/pageLifecycle';

function contents() {
  const c = new EventEmitter();
  const log: string[] = [];
  const reasons: PageGoneReason[] = [];
  trackPageLifecycle(c, {
    onPageGone: (reason) => {
      log.push('gone');
      reasons.push(reason);
    },
    onLoaded: () => log.push('loaded'), onDestroyed: () => log.push('destroyed'),
  });
  return { c, log, reasons };
}

describe('trackPageLifecycle', () => {
  it('a cancelled navigation (a file dropped outside a drop zone, location.href = file://…) releases nothing', () => {
    const { c, log } = contents();
    c.emit('did-start-navigation', { url: 'file:///Users/alex/Desktop/notes.txt', isMainFrame: true, isSameDocument: false });
    c.emit('will-navigate', { preventDefault() {} }, 'file:///Users/alex/Desktop/notes.txt');
    // an in-page (hash) navigation neither
    c.emit('did-start-navigation', { url: 'file:///app/index.html#/mission', isMainFrame: true, isSameDocument: true });
    c.emit('did-navigate-in-page', {}, 'file:///app/index.html#/mission', true);
    expect(log).toEqual([]);
  });

  it('the first load and a reload: gone at commit, loaded after', () => {
    const { c, log } = contents();
    c.emit('did-start-navigation', { url: 'file:///app/index.html', isMainFrame: true, isSameDocument: false });
    c.emit('did-frame-navigate', {}, 'file:///app/index.html', 200, 'OK', true);
    c.emit('did-navigate', {}, 'file:///app/index.html', 200, 'OK');
    c.emit('did-finish-load');
    expect(log).toEqual(['gone', 'loaded']);
  });

  it('an error page replaces the document; an aborted or sub-frame failure does not', () => {
    const { c, log } = contents();
    c.emit('did-fail-load', {}, ERR_ABORTED, 'ERR_ABORTED', 'file:///app/index.html', true);
    c.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///app/frame.html', false);
    expect(log).toEqual([]);
    c.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///app/missing.html', true);
    c.emit('did-finish-load');
    expect(log).toEqual(['gone', 'loaded']);
  });

  it('a renderer crash and the destroyed webContents release', () => {
    const { c, log } = contents();
    c.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 });
    c.emit('destroyed');
    c.emit('destroyed');
    expect(log).toEqual(['gone', 'gone', 'destroyed']);
  });

  it('says why the page went, so a session window tells a reload from a crash from a close (§5.10)', () => {
    const { c, reasons } = contents();
    c.emit('did-navigate', {}, 'file:///app/index.html', 200, 'OK');
    c.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'file:///app/missing.html', true);
    c.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 });
    c.emit('destroyed');
    expect(reasons).toEqual(['navigate', 'failLoad', 'crash', 'destroyed']);
  });
});
