// Agent browser tool rows (ARCHITECTURE §5.19, DESIGN §6.14, TF 5.14): the verb reads "Browser" (Claude in Chrome keeps "Chrome"), the
// target says what each muxcode-browser tool does in one line, and screenshots count like Claude in Chrome's. Placeholder data only.
import { describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { agentBrowserTarget, toolMeta, toolTarget, toolVerb } from '../../../../src/renderer/src/components/session/chat/toolInfo';

type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;

const item = (name: string, input: unknown, extra: Partial<ToolItem> = {}): ToolItem => ({
  kind: 'tool_use', id: `msg:${name}`, toolUseId: `toolu_${name}`, name, input, status: 'done', ts: 0, segmentIndex: 0, ...extra,
});
const browser = (tool: string, input: Record<string, unknown> = {}, extra: Partial<ToolItem> = {}) => item(`mcp__muxcode-browser__${tool}`, input, extra);
const shot = { src: 'data:image/jpeg;base64,AAAA', mediaType: 'image/jpeg' };

describe('agent browser rows: verb', () => {
  it('names agent browser tools "Browser" and Claude in Chrome tools "Chrome"; other MCP tools keep their server', () => {
    expect(toolVerb(browser('navigate', { url: 'https://calendar.example.com' }))).toBe('Browser');
    expect(toolVerb(browser('snapshot'))).toBe('Browser');
    expect(toolVerb(item('mcp__claude-in-chrome__navigate', { url: 'https://example.com' }))).toBe('Chrome');
    expect(toolVerb(item('mcp__linear__get_issue', { id: 'HAR-12' }))).toBe('linear');
  });
});

describe('agentBrowserTarget', () => {
  it('navigate: the URL without its scheme, or the history action', () => {
    expect(agentBrowserTarget('navigate', { url: 'https://calendar.example.com/team/harbor' })).toBe('calendar.example.com/team/harbor');
    expect(agentBrowserTarget('navigate', { url: 'http://localhost:5173/' })).toBe('localhost:5173/');
    expect(agentBrowserTarget('navigate', { url: 'staging.harbor.example.com' })).toBe('staging.harbor.example.com');
    expect(agentBrowserTarget('navigate', { action: 'back' })).toBe('go back');
    expect(agentBrowserTarget('navigate', { action: 'forward' })).toBe('go forward');
    expect(agentBrowserTarget('navigate', { action: 'reload', url: 'https://example.com' })).toBe('reload');
  });
  it('tabs: open, select, close and list', () => {
    expect(agentBrowserTarget('open_tab', { url: 'https://tempo.example.com/board' })).toBe('tempo.example.com/board');
    expect(agentBrowserTarget('open_tab', {})).toBe('new tab');
    expect(agentBrowserTarget('select_tab', { index: 2 })).toBe('tab 2');
    expect(agentBrowserTarget('close_tab', {})).toBe('close tab');
    expect(agentBrowserTarget('close_tab', { index: 0 })).toBe('close tab 0');
    expect(agentBrowserTarget('tabs', {})).toBe('tabs');
    expect(agentBrowserTarget('snapshot', {})).toBe('read the page');
  });
  it('click, type, press_key, select_option and hover name the element (its ref when there is no description)', () => {
    expect(agentBrowserTarget('click', { ref: 'e9', element: 'Pontoon inspection' })).toBe('Pontoon inspection');
    expect(agentBrowserTarget('click', { ref: 'e9' })).toBe('e9');
    expect(agentBrowserTarget('click', { ref: 'e9', element: 'Pontoon inspection', double: true })).toBe('double-click Pontoon inspection');
    expect(agentBrowserTarget('type', { ref: 'e4', element: 'Search field', text: 'Berths' })).toBe('type “Berths” into Search field');
    expect(agentBrowserTarget('type', { ref: 'e4', text: 'North\n  pontoon' })).toBe('type “North pontoon”');
    expect(agentBrowserTarget('press_key', { key: 'Enter' })).toBe('press Enter');
    expect(agentBrowserTarget('select_option', { ref: 'e5', values: ['Monday', 'Tuesday'] })).toBe('choose Monday, Tuesday');
    expect(agentBrowserTarget('hover', { ref: 'e7', element: 'Crane booking' })).toBe('hover Crane booking');
    expect(agentBrowserTarget('hover', { ref: 'e7' })).toBe('hover e7');
  });
  it('scroll, screenshot and wait_for', () => {
    expect(agentBrowserTarget('scroll', { direction: 'up' })).toBe('scroll up');
    expect(agentBrowserTarget('scroll', { direction: 'down', amount: 1200 })).toBe('scroll down 1200 px');
    expect(agentBrowserTarget('scroll', {})).toBe('scroll down');
    expect(agentBrowserTarget('scroll', { ref: 'e11', direction: 'up' })).toBe('scroll to e11');
    expect(agentBrowserTarget('screenshot', {})).toBe('screenshot');
    expect(agentBrowserTarget('screenshot', { fullPage: true })).toBe('full-page screenshot');
    expect(agentBrowserTarget('wait_for', { text: 'Saved' })).toBe('wait for “Saved”');
    expect(agentBrowserTarget('wait_for', { textGone: 'Loading…' })).toBe('wait until “Loading…” is gone');
    expect(agentBrowserTarget('wait_for', { seconds: 3 })).toBe('wait 3 s');
  });
  it('evaluate, console, upload_file and handle_dialog', () => {
    expect(agentBrowserTarget('evaluate', { expression: '  document.title\n  + " (draft)"' })).toBe('document.title');
    expect(agentBrowserTarget('console', {})).toBe('console');
    expect(agentBrowserTarget('console', { onlyErrors: true })).toBe('console errors');
    expect(agentBrowserTarget('upload_file', { ref: 'e3', paths: ['/Users/alex/Documents/berths.csv', '/Users/alex/Documents/moorings.csv'] }))
      .toBe('berths.csv, moorings.csv');
    expect(agentBrowserTarget('handle_dialog', { accept: true })).toBe('accept dialog');
    expect(agentBrowserTarget('handle_dialog', { accept: false })).toBe('dismiss dialog');
  });
  it('reads inputs leniently: wrong types and unknown tools never throw', () => {
    expect(agentBrowserTarget('select_tab', { index: '2' })).toBe('select tab');
    expect(agentBrowserTarget('upload_file', { paths: 'berths.csv' })).toBe('upload files');
    expect(agentBrowserTarget('evaluate', {})).toBe('run JavaScript');
    expect(agentBrowserTarget('drag_and_drop', { from: 'e1' })).toBe('drag and drop');
  });
  it('toolTarget uses it for muxcode-browser tools only', () => {
    expect(toolTarget(browser('click', { ref: 'e9', element: 'Pontoon inspection' }))).toBe('Pontoon inspection');
    expect(toolTarget(browser('snapshot'))).toBe('read the page');
    expect(toolTarget(item('mcp__claude-in-chrome__read_page', {}))).toBe('read the page');
    expect(toolTarget(item('mcp__linear__get_issue', { id: 'HAR-12' }))).toBe('get_issue  HAR-12');
  });
});

describe('agent browser rows: meta', () => {
  it('counts returned images as screenshots, like Claude in Chrome', () => {
    const result = (images: typeof shot[]) => ({ result: { text: 'Page: Harbor team — https://calendar.example.com/team/harbor', isError: false, images } });
    expect(toolMeta(browser('screenshot', {}, result([shot])))).toEqual({ text: 'screenshot' });
    expect(toolMeta(browser('screenshot', { fullPage: true }, result([shot, shot])))).toEqual({ text: '2 screenshots' });
    expect(toolMeta(browser('snapshot', {}, result([])))).toEqual({});
    expect(toolMeta(item('mcp__figma__export', {}, result([shot])))).toEqual({ text: '1 image' });
    expect(toolMeta(browser('click', { ref: 'e9' }, { status: 'denied' }))).toEqual({ text: 'denied' });
  });
});
