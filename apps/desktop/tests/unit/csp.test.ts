// Renderer CSP (BUILD-NOTES §7): production pages connect to their own origin only; the dev server's HMR allowance (localhost) and the
// react-refresh preamble ('unsafe-inline') are added only while serving (vite.renderer.config.ts, apply: 'serve'). The built page is
// checked by tests/e2e/smoke.spec.ts.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { relaxCspForDevServer } from '../../vite.renderer.config';

const ROOT = path.resolve(__dirname, '../..');

function csp(html: string): Map<string, string> {
  const m = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html);
  expect(m, 'CSP meta tag').not.toBeNull();
  return new Map(m![1]!.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const [name, ...values] = d.split(/\s+/);
    return [name!, values.join(' ')];
  }));
}

describe('renderer CSP', () => {
  it('index.html: connect-src self only, no inline scripts', () => {
    const policy = csp(readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8'));
    expect(policy.get('connect-src')).toBe("'self'");
    expect(policy.get('script-src')).toBe("'self' 'wasm-unsafe-eval'");
    expect(policy.get('object-src')).toBe("'none'");
    // tool-result screenshots load from the app's own muxcode-image:// protocol (ARCHITECTURE §5.8 Tool images), nothing remote
    expect(policy.get('img-src')).toBe("'self' data: blob: muxcode-image:");
  });

  it('the dev server adds localhost to connect-src and unsafe-inline to script-src', () => {
    const policy = csp(relaxCspForDevServer(readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8')));
    expect(policy.get('connect-src')).toBe("'self' ws://localhost:* http://localhost:*");
    expect(policy.get('script-src')).toBe("'self' 'unsafe-inline' 'wasm-unsafe-eval'");
  });

});
