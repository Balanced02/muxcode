// Claude in Chrome (docs/technical-findings.md TF 5.13): the MCP server Claude Code 2.1.273 wires in-process with `--chrome`, its tool
// names, and the answers MuxCode reads with `mcp_call` (list_connected_browsers). Pure: no node or electron imports.

import type { ChromeBrowser } from './models';

export const CHROME_MCP_SERVER = 'claude-in-chrome';
export const CHROME_TOOL_PREFIX = `mcp__${CHROME_MCP_SERVER}__`;
/** Where the extension is installed from (the CLI's own "not connected" text links here). */
export const CHROME_EXTENSION_URL = 'https://claude.ai/chrome';
export const CHROME_LIST_BROWSERS_TOOL = `${CHROME_TOOL_PREFIX}list_connected_browsers`;
export const CHROME_SELECT_BROWSER_TOOL = `${CHROME_TOOL_PREFIX}select_browser`;

export const isChromeTool = (name: string): boolean => name.startsWith(CHROME_TOOL_PREFIX);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Epoch ms from a number (seconds or ms) or a date string; undefined otherwise. */
function epochMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === 'string' && v.trim()) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
}

function browserOf(v: unknown): ChromeBrowser | undefined {
  if (!isObj(v)) return undefined;
  const deviceId = typeof v.deviceId === 'string' ? v.deviceId.trim() : '';
  if (!deviceId) return undefined;
  const b: ChromeBrowser = { deviceId, name: typeof v.name === 'string' && v.name.trim() ? v.name.trim() : 'Browser' };
  if (typeof v.osPlatform === 'string' && v.osPlatform.trim()) b.osPlatform = v.osPlatform.trim();
  const at = epochMs(v.connectedAt);
  if (at !== undefined) b.connectedAt = at;
  if (typeof v.isLocal === 'boolean') b.isLocal = v.isLocal;
  return b;
}

/** The text of an MCP tool result (`{ content: [{ type: 'text', text }] }`), blocks joined by newlines. */
export function mcpResultText(result: unknown): string {
  const content = isObj(result) ? result.content : undefined;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => isObj(b) && b.type === 'text' && typeof b.text === 'string').map((b) => (b as { text: string }).text).join('\n');
}

/**
 * An `mcp_call` answer of list_connected_browsers: the browsers (a JSON array, or an object with `browsers`), or — when the text is not
 * such JSON (the CLI's "Browser extension is not connected…") — no browsers and that text as `message`.
 */
export function parseConnectedBrowsers(result: unknown): { browsers: ChromeBrowser[]; message?: string } {
  const text = mcpResultText(result).trim();
  const structured = isObj(result) ? result.structuredContent : undefined;
  let parsed: unknown = structured;
  if (parsed === undefined && text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
  }
  const list = Array.isArray(parsed) ? parsed : isObj(parsed) && Array.isArray(parsed.browsers) ? parsed.browsers : undefined;
  if (list) return { browsers: list.map(browserOf).filter((b): b is ChromeBrowser => !!b) };
  return text ? { browsers: [], message: text.length > 600 ? `${text.slice(0, 600)}…` : text } : { browsers: [] };
}
