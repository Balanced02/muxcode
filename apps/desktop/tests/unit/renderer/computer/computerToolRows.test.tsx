// @vitest-environment jsdom
// Computer control's tool rows in the transcript (plan §6.2): each muxcode-computer call reads "Computer" with a monitor icon, its app
// and what it did ("access Preview · see", "Preview · screenshot"), and a screenshot row counts its pictures. A click says what it did
// ("Clicked “Continue” in Preview", the pixel), and one the screen changed under says why in the owner's words, in the warning tone
// (Phase C). Placeholder apps only.
import { cleanup, render } from '@testing-library/react';
import { Monitor } from 'lucide-react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { toolIcon } from '../../../../src/renderer/src/components/session/chat/ToolCard';
import { Transcript } from '../../../../src/renderer/src/components/session/chat/Transcript';
import { installDomShims, text, tool, user } from '../session/fixtures';

beforeAll(installDomShims);
afterEach(cleanup);

describe('computer tool rows', () => {
  it('use the monitor icon (and only MuxCode’s own computer tools do)', () => {
    expect(toolIcon('mcp__muxcode-computer__screenshot')).toBe(Monitor);
    expect(toolIcon('mcp__muxcode-computer__request_access')).toBe(Monitor);
    expect(toolIcon('mcp__muxcode-computer__not_a_tool')).not.toBe(Monitor);
    expect(toolIcon('mcp__claude-in-chrome__computer')).not.toBe(Monitor);
  });

  it('read "Computer" with the app and what was done', () => {
    const items: ChatItem[] = [
      user('u1', 'Compare the schedule with the calendar.'),
      tool('t1', 'mcp__muxcode-computer__request_access', { app: 'com.apple.Preview', level: 'see', reason: 'Read the schedule.' }, 'done', {
        result: { text: 'Allowed: Preview — see for this session.', isError: false },
      }),
      tool('t2', 'mcp__muxcode-computer__screenshot', { app: 'com.apple.Preview' }, 'done', {
        result: { text: 'Screenshot 1 of Preview on display 1 · 1372 × 887 px.', isError: false, images: [{ mediaType: 'image/png', src: 'data:image/png;base64,iVBORw0KGgo=' }] },
      }),
      text('a1', 'The PDF lists 8 bookings.'),
    ];
    render(
      <SessionChatProvider value={{ conversationId: 'conv-rows', cwd: '/Users/alex/Projects/tempo', userInitial: 'A', focusBanner: () => false }}>
        <Transcript items={items} running={false} />
      </SessionChatProvider>,
    );
    const row = (name: string) => document.querySelector<HTMLElement>(`[data-tool="mcp__muxcode-computer__${name}"]`)!;
    expect(row('request_access').textContent).toMatch(/^Computer\s*access Preview · see/);
    expect(row('screenshot').textContent).toMatch(/^Computer\s*Preview · screenshot\s*screenshot/);
  });
});

describe('click rows (Phase C)', () => {
  it('say what was done and where; one that was not done says why, in the warning tone, and a failure in the error tone', () => {
    const items: ChatItem[] = [
      user('u1', 'Press Continue in the report.'),
      tool('t1', 'mcp__muxcode-computer__click', { x: 686, y: 491 }, 'done', {
        result: { text: 'Clicked “Continue” in Preview. Take a screenshot to see the result.', isError: false },
      }),
      tool('t2', 'mcp__muxcode-computer__double_click', { x: 300, y: 200 }, 'done', {
        result: { text: 'Double-clicked in Finder. Take a screenshot to see the result.', isError: false },
      }),
      tool('t3', 'mcp__muxcode-computer__scroll', { x: 686, y: 491, direction: 'down' }, 'done', {
        result: { text: 'Scrolled down 3 lines in Preview. Take a screenshot to see the result.', isError: false },
      }),
      tool('t4', 'mcp__muxcode-computer__drag', { from_x: 410, from_y: 220, to_x: 610, to_y: 220 }, 'done', {
        result: { text: 'Dragged in Finder from (410, 220) to (610, 220). Take a screenshot to see the result.', isError: false },
      }),
      tool('t5', 'mcp__muxcode-computer__click', { x: 10, y: 10 }, 'done', {
        result: { text: 'Not done: at that point Notes is on top of Preview. Pick a point you can see, or ask the user to bring Preview forward.', isError: false },
      }),
      tool('t6', 'mcp__muxcode-computer__click', { x: 10, y: 10 }, 'error', {
        result: { text: "The helper doesn't have Accessibility permission, so it can only take screenshots. Ask the user to grant Accessibility to “MuxCode Computer Helper” (never to MuxCode itself): Settings › Computer control has a button for it.", isError: true },
      }),
      text('a1', 'Done.'),
    ];
    render(
      <SessionChatProvider value={{ conversationId: 'conv-click-rows', cwd: '/Users/alex/Projects/tempo', userInitial: 'A', focusBanner: () => false }}>
        <Transcript items={items} running={false} />
      </SessionChatProvider>,
    );
    const rows = [...document.querySelectorAll<HTMLElement>('[data-tool^="mcp__muxcode-computer__"]')];
    expect(rows.map((r) => r.textContent)).toEqual([
      'ComputerClicked “Continue” in Preview(686, 491)',
      'ComputerDouble-clicked in Finder(300, 200)',
      'ComputerScrolled in Previewdown 3 lines',
      'ComputerDragged in Finder(410, 220) → (610, 220)',
      'Computerclick (10, 10)not doneNot done: Notes was on top of Preview',
      'Computerclick (10, 10)failedNot done: clicking needs Accessibility for MuxCode Computer Helper',
    ]);
    const lines = [...document.querySelectorAll<HTMLElement>('[data-testid="tool-error-line"]')];
    expect(lines.map((l) => [l.textContent, l.className.includes('text-warning-text'), l.className.includes('text-error-text')])).toEqual([
      ['Not done: Notes was on top of Preview', true, false],
      ['Not done: clicking needs Accessibility for MuxCode Computer Helper', false, true],
    ]);
  });
});
