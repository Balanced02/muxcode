// Claude in Chrome answers (TF 5.13): list_connected_browsers through mcp_call is JSON text (or the CLI's "not connected" text); tool
// names carry the claude-in-chrome server.
import { describe, expect, it } from 'vitest';
import { CHROME_TOOL_PREFIX, isChromeTool, mcpResultText, parseConnectedBrowsers } from '@shared/chrome';

const text = (t: string) => ({ content: [{ type: 'text', text: t }] });

describe('parseConnectedBrowsers', () => {
  it('reads a JSON array of browsers: device id and name kept, connectedAt in ms (seconds or a date string), unknown fields dropped', () => {
    const browsers = [
      { deviceId: 'dev-1', name: 'Chrome · Work', osPlatform: 'macOS', connectedAt: 1_790_000_000, isLocal: true, extra: 'x' },
      { deviceId: 'dev-2', name: '', connectedAt: '2026-09-17T10:00:00.000Z' },
      { deviceId: '  ', name: 'no id' },
      'not a browser',
    ];
    expect(parseConnectedBrowsers(text(JSON.stringify(browsers)))).toEqual({
      browsers: [
        { deviceId: 'dev-1', name: 'Chrome · Work', osPlatform: 'macOS', connectedAt: 1_790_000_000_000, isLocal: true },
        { deviceId: 'dev-2', name: 'Browser', connectedAt: Date.parse('2026-09-17T10:00:00.000Z') },
      ],
    });
    expect(parseConnectedBrowsers(text(JSON.stringify({ browsers: [{ deviceId: 'dev-3', name: 'Edge', connectedAt: 1_790_000_000_123 }] }))))
      .toEqual({ browsers: [{ deviceId: 'dev-3', name: 'Edge', connectedAt: 1_790_000_000_123 }] });
    expect(parseConnectedBrowsers({ structuredContent: [{ deviceId: 'dev-4', name: 'Brave' }], content: [] })).toEqual({ browsers: [{ deviceId: 'dev-4', name: 'Brave' }] });
    expect(parseConnectedBrowsers(text('[]'))).toEqual({ browsers: [] });
  });

  it("keeps the CLI's text when it is not a browser list (no extension connected), capped", () => {
    const notConnected = 'Browser extension is not connected. Please ensure the Claude browser extension is installed and running (https://claude.ai/chrome).';
    expect(parseConnectedBrowsers(text(notConnected))).toEqual({ browsers: [], message: notConnected });
    expect(parseConnectedBrowsers(text('x'.repeat(2000))).message).toHaveLength(601);
    expect(parseConnectedBrowsers(undefined)).toEqual({ browsers: [] });
    expect(parseConnectedBrowsers({ content: 'plain text answer' })).toEqual({ browsers: [], message: 'plain text answer' });
  });

  it('mcpResultText joins text blocks only; isChromeTool matches the server prefix', () => {
    expect(mcpResultText({ content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x' }, { type: 'text', text: 'b' }] })).toBe('a\nb');
    expect(mcpResultText(null)).toBe('');
    expect(CHROME_TOOL_PREFIX).toBe('mcp__claude-in-chrome__');
    expect(isChromeTool('mcp__claude-in-chrome__navigate')).toBe(true);
    expect(isChromeTool('mcp__claude-in-chromes__navigate')).toBe(false);
    expect(isChromeTool('mcp__linear__get_issue')).toBe(false);
  });
});
