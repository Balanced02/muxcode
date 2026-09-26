// @vitest-environment jsdom
// Computer control's tool rows in the transcript (plan §6.2): each muxcode-computer call reads "Computer" with a monitor icon, its app
// and what it did ("access Preview · see", "Preview · screenshot"), and a screenshot row counts its pictures. Placeholder apps only.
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
    expect(toolIcon('mcp__muxcode-browser__click')).not.toBe(Monitor);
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
