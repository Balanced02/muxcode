// What Mission Control's inbox keeps for itself once the model is shared (@shared/inbox/model, tested in tests/unit/shared/inbox): the
// two-pane layout, and the Myers line diff behind a proposed edit's "+1 −1", which packages/shared cannot carry (without it the shared
// model counts the whole block) and which the view passes in as `RowContext.editHunks`.
import { describe, expect, it } from 'vitest';
import { buildInbox, itemAriaLabel, rowLine, type InboxInput } from '@shared/inbox/model';
import { editHunks } from '../../../../src/renderer/src/components/session/chat/toolInfo';
import { inboxLayout } from '../../../../src/renderer/src/components/mission/inbox/inboxLayout';
import { ACCOUNTS, NOW, USAGE, request, summary } from '../../shared/inbox/builders';

const input = (): InboxInput => ({
  summaries: [
    summary('edit', 'p', 'awaiting', {
      live: {
        phase: 'requires_action',
        pendingPermissions: [request('edit', { toolName: 'Edit', createdAt: NOW, input: { file_path: '/Users/alex/Projects/p/src/a.ts', old_string: 'a\nb\nc', new_string: 'a\nX\nc' } })],
      },
    }),
  ],
  liveOverrides: {}, usage: USAGE, accounts: ACCOUNTS, dismissedErrors: new Set(), now: NOW,
});

describe('the renderer half of the inbox', () => {
  it('counts a proposed edit with the injected Myers diff; the shared default counts the whole block', () => {
    const item = buildInbox(input()).flat[0]!;
    expect(rowLine(item, { now: NOW, editHunks })).toMatchObject({ verb: 'Edit', stats: { add: 1, del: 1 } });
    expect(rowLine(item, { now: NOW })).toMatchObject({ verb: 'Edit', stats: { add: 3, del: 3 } });
    expect(itemAriaLabel(item, { projectName: 'Harbor', now: NOW, cwd: item.summary.conversation.cwd, editHunks })).toContain('Permission: Edit src/a.ts');
  });

  it('two panes when there is room (jsdom measures 0)', () => {
    expect([inboxLayout(0), inboxLayout(819), inboxLayout(820)]).toEqual(['two', 'one', 'two']);
  });
});
