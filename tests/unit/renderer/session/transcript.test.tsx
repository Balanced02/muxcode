// @vitest-environment jsdom
// Transcript grouping (blocks.ts), tool rows and meta, diff cards for Edit / MultiEdit / Write, Bash output, the continuation
// divider, handoff summary, limit card and @-mention chips (DESIGN §4, §6.1; ARCHITECTURE §3).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { buildTranscript } from '../../../../src/renderer/src/components/session/chat/blocks';
import { ContinuationDivider } from '../../../../src/renderer/src/components/session/chat/Dividers';
import { composePrompt, findMentions, parsePrompt } from '../../../../src/renderer/src/components/session/chat/mentions';
import { SessionChatProvider } from '../../../../src/renderer/src/components/session/chat/SessionContext';
import { ToolDiffCard } from '../../../../src/renderer/src/components/session/chat/ToolBlocks';
import { editHunks, patchStats, toolMeta, toolTarget } from '../../../../src/renderer/src/components/session/chat/toolInfo';
import { Transcript } from '../../../../src/renderer/src/components/session/chat/Transcript';
import { HARBOR, installDomShims, result, seedAccounts, text, tool, user } from './fixtures';

beforeAll(installDomShims);
beforeEach(seedAccounts);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const withContext = (ui: React.ReactElement) => (
  <SessionChatProvider value={{ conversationId: 'conv-1', cwd: HARBOR, userInitial: 'A', focusBanner: () => true }}>{ui}</SessionChatProvider>
);

describe('buildTranscript: tool grouping', () => {
  it('groups consecutive tool calls of a turn into one card, split by text, closed by turn_result', () => {
    const items: ChatItem[] = [
      user('u1', 'Fix the header'),
      text('a1', 'Looking at it.'),
      tool('t1', 'Read', { file_path: `${HARBOR}/src/screens/CarerHome.tsx` }),
      tool('t2', 'Grep', { pattern: 'styles.header' }),
      tool('t3', 'Edit', { file_path: `${HARBOR}/src/screens/CarerHome.tsx`, old_string: 'a', new_string: 'b' }),
      text('a2', 'Done.'),
      tool('t4', 'Bash', { command: 'npm test' }, 'running'),
      result('r1'),
      text('a3', 'Next turn without a prompt.'),
    ];
    const { blocks } = buildTranscript(items);
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'assistant', 'assistant']);
    const turn = blocks[1]!;
    if (turn.kind !== 'assistant') throw new Error('expected an assistant turn');
    expect(turn.parts.map((p) => p.kind)).toEqual(['text', 'tools', 'diff', 'text', 'tools']);
    const cards = turn.parts.filter((p) => p.kind === 'tools');
    expect(cards.map((c) => (c.kind === 'tools' ? c.tools.map((t) => t.id) : []))).toEqual([['t1', 't2', 't3'], ['t4']]);
    expect(turn.result?.id).toBe('r1');
  });

  it('adds diff cards only for finished edits and output blocks only for Bash calls that ran', () => {
    const items: ChatItem[] = [
      tool('e1', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }, 'running'),
      tool('e2', 'Write', { file_path: 'b.ts', content: 'export {};\n' }),
      tool('e3', 'MultiEdit', { file_path: 'c.ts', edits: [{ old_string: 'p', new_string: 'q' }] }, 'denied'),
      tool('b1', 'Bash', { command: 'npm test' }, 'done', { result: { text: 'PASS', isError: false } }),
      tool('b2', 'Bash', { command: 'rm -rf cache' }, 'denied', { result: { text: "The user doesn't want to proceed with this tool use.", isError: true } }),
      tool('b3', 'Bash', { command: 'npm run lint' }, 'error', { result: { text: '', isError: true, structured: { stdout: '', stderr: '2 problems', interrupted: false } } }),
    ];
    const turn = buildTranscript(items).blocks[0]!;
    if (turn.kind !== 'assistant') throw new Error('expected an assistant turn');
    expect(turn.parts.map((p) => `${p.kind}:${'tool' in p ? p.tool.id : ''}`)).toEqual(['tools:', 'diff:e2', 'bash:b1', 'bash:b3']);
  });

  it('nests subagent items under their Task row and renders only the latest task update as the checklist', () => {
    const items: ChatItem[] = [
      tool('todo1', 'TodoWrite', { todos: [{ content: 'One', status: 'pending' }] }),
      tool('agent', 'Task', { description: 'Explore routine storage' }),
      tool('sub1', 'Glob', { pattern: '**/*.ts' }, 'done', { parentToolUseId: 'toolu_agent' }),
      text('sub2', 'Found it', { parentToolUseId: 'toolu_agent' }),
      tool('todo2', 'TodoWrite', { todos: [{ content: 'One', status: 'completed' }, { content: 'Two', status: 'in_progress' }] }),
    ];
    const { blocks, children } = buildTranscript(items);
    const turn = blocks[0]!;
    if (turn.kind !== 'assistant') throw new Error('expected an assistant turn');
    expect(turn.parts.map((p) => p.kind)).toEqual(['tools', 'tasks']);
    const card = turn.parts[0]!;
    expect(card.kind === 'tools' && card.tools.map((t) => t.id)).toEqual(['todo1', 'agent']);
    expect(turn.parts[1]!.kind === 'tasks' && turn.parts[1]!.tool.id).toBe('todo2');
    expect(children.get('toolu_agent')?.map((c) => c.id)).toEqual(['sub1', 'sub2']);
  });

  it('keeps notes inside a turn and makes dividers, limits and orphan notes their own blocks', () => {
    const items: ChatItem[] = [
      { kind: 'system_note', id: 'n0', level: 'error', text: 'API error', ts: 1, segmentIndex: 0 },
      text('a1', 'Hi'),
      { kind: 'system_note', id: 'n1', level: 'warn', text: 'Retrying', ts: 2, segmentIndex: 0 },
      { kind: 'compact_boundary', id: 'c1', preTokens: 120_000, ts: 3, segmentIndex: 0 },
      { kind: 'account_switch', id: 's1', fromAccountId: 'acc-claude', toAccountId: 'acc-claude-work', ts: 4, segmentIndex: 1 },
      { kind: 'limit', id: 'l1', ts: 5, segmentIndex: 1, block: { accountId: 'acc-claude-work', kind: 'five_hour', scope: 'account', resetsAt: null, observedAt: 5 } },
    ];
    const { blocks } = buildTranscript(items);
    expect(blocks.map((b) => b.kind)).toEqual(['note', 'assistant', 'compact', 'switch', 'limit']);
    const turn = blocks[1]!;
    expect(turn.kind === 'assistant' && turn.parts.map((p) => p.kind)).toEqual(['text', 'note']);
  });

  it("drops the CLI's limit error note when the limit item follows it (the card says it once); other error notes stay", () => {
    const block = { accountId: 'acc-claude-work', kind: 'five_hour' as const, scope: 'account' as const, resetsAt: null, observedAt: 5 };
    const cli = "You've hit your session limit · resets 3pm (UTC)";
    // Inside a turn, with a turn result between the note and the limit item.
    const inTurn: ChatItem[] = [
      user('u1', 'Keep going'),
      text('a1', 'Working on it.'),
      { kind: 'system_note', id: 'n1', level: 'error', text: cli, ts: 3, segmentIndex: 0 },
      { kind: 'turn_result', id: 'r1', isError: true, ts: 4, segmentIndex: 0 },
      { kind: 'limit', id: 'l1', ts: 5, segmentIndex: 0, block },
    ];
    const { blocks } = buildTranscript(inTurn);
    expect(blocks.map((b) => b.kind)).toEqual(['user', 'assistant', 'limit']);
    const turn = blocks[1]!;
    expect(turn.kind === 'assistant' && turn.parts.map((p) => p.kind)).toEqual(['text']);
    expect(blocks[2]!.kind === 'limit' && blocks[2]!.cliText).toBe(cli);
    // A standalone note right before the limit.
    expect(buildTranscript([inTurn[2]!, inTurn[4]!]).blocks.map((b) => b.kind)).toEqual(['limit']);
    // No limit item after it (a false positive, TF 4.2), another segment, or something else in between: the red note stays.
    expect(buildTranscript([inTurn[2]!]).blocks.map((b) => b.kind)).toEqual(['note']);
    expect(buildTranscript([inTurn[2]!, { ...inTurn[4]!, segmentIndex: 1 } as ChatItem]).blocks.map((b) => b.kind)).toEqual(['note', 'limit']);
    expect(buildTranscript([inTurn[2]!, user('u2', 'Again'), inTurn[4]!]).blocks.map((b) => b.kind)).toEqual(['note', 'user', 'limit']);
  });

  it('renders one tool card with rows, targets relative to the cwd and meta', () => {
    const items: ChatItem[] = [
      text('a1', 'Reading.'),
      tool('t1', 'Read', { file_path: `${HARBOR}/src/screens/CarerHome.tsx` }, 'done', { result: { text: '', isError: false, structured: { type: 'text', file: { numLines: 142 } } } }),
      tool('t2', 'Grep', { pattern: 'styles.header' }, 'done', { result: { text: '', isError: false, structured: { numMatches: 3, numFiles: 2 } } }),
      tool('t3', 'Bash', { command: 'npm test -- CarerHome' }, 'running'),
    ];
    render(withContext(<Transcript items={items} />));
    const cards = screen.getAllByTestId('tool-card');
    expect(cards).toHaveLength(1);
    const rows = within(cards[0]!).getAllByText(/Read|Grep|Bash/).map((el) => el.textContent);
    expect(rows).toEqual(['Read', 'Grep', 'Bash']);
    expect(within(cards[0]!).getByText('src/screens/CarerHome.tsx')).toBeTruthy();
    expect(within(cards[0]!).getByText('142 lines')).toBeTruthy();
    expect(within(cards[0]!).getByText('3 matches')).toBeTruthy();
    expect(within(cards[0]!).getByRole('status', { name: 'Running' })).toBeTruthy();
  });

  it('expands a subagent row into nested rows', () => {
    const items: ChatItem[] = [
      tool('agent', 'Agent', { description: 'Explore routine storage' }),
      tool('sub1', 'Glob', { pattern: 'src/routines/**/*.ts' }, 'done', { parentToolUseId: 'toolu_agent', result: { text: '', isError: false, structured: { numFiles: 6 } } }),
    ];
    render(withContext(<Transcript items={items} />));
    expect(screen.getByText('1 tool use')).toBeTruthy();
    expect(screen.queryByTestId('subagent-rows')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Explore routine storage/ }));
    expect(within(screen.getByTestId('subagent-rows')).getByText('src/routines/**/*.ts')).toBeTruthy();
  });
});

describe('diff cards for Edit / MultiEdit / Write', () => {
  const rowsOf = (container: HTMLElement) => [...container.querySelectorAll('[data-kind]')].map((r) => r.getAttribute('data-kind'));

  it('Edit: uses the CLI structuredPatch (real line numbers) when the result carries one', () => {
    const edit = tool('e1', 'Edit', { file_path: `${HARBOR}/src/screens/CarerHome.tsx`, old_string: 'a', new_string: 'b' }, 'done', {
      result: {
        text: 'The file has been updated.', isError: false,
        structured: { structuredPatch: [{ oldStart: 61, oldLines: 3, newStart: 61, newLines: 3, lines: [' export function CarerHome() {', '-  <View style={styles.header}>', '+  <View style={[styles.header, compact && styles.compact]}>', ' }'] }] },
      },
    });
    const { container } = render(withContext(<ToolDiffCard tool={edit} />));
    expect(screen.getByText('src/screens/CarerHome.tsx')).toBeTruthy();
    expect(rowsOf(container)).toEqual(['context', 'del', 'add', 'context']);
    const first = container.querySelector('[data-kind="context"]')!;
    expect(first.textContent).toContain('61');
    expect(toolMeta(edit)).toEqual({ additions: 1, deletions: 1 });
  });

  it('Edit without a structured result diffs old_string against new_string', () => {
    const edit = tool('e2', 'Edit', { file_path: 'src/a.ts', old_string: 'const a = 1;\nconst b = 2;', new_string: 'const a = 1;\nconst b = 3;\nconst c = 4;' });
    const { container } = render(withContext(<ToolDiffCard tool={edit} />));
    expect(rowsOf(container)).toEqual(['context', 'del', 'add', 'add']);
    expect(patchStats(editHunks(edit))).toEqual({ additions: 2, deletions: 1 });
  });

  it('MultiEdit: one card with a hunk per edit', () => {
    const multi = tool('m1', 'MultiEdit', {
      file_path: `${HARBOR}/src/routines/RoutineEditor.tsx`,
      edits: [{ old_string: 'import A;', new_string: 'import A;\nimport B;' }, { old_string: 'old line', new_string: 'new line' }],
    });
    const { container } = render(withContext(<ToolDiffCard tool={multi} />));
    expect(screen.getAllByTestId('diff-view')).toHaveLength(1);
    expect(rowsOf(container)).toEqual(['context', 'add', 'hunk', 'del', 'add']);
    expect(toolTarget(multi, HARBOR)).toBe('src/routines/RoutineEditor.tsx');
  });

  it('Write of a new file is all additions, collapsed after 12 lines with "Show all"', () => {
    const content = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const write = tool('w1', 'Write', { file_path: 'src/new.ts', content });
    const { container } = render(withContext(<ToolDiffCard tool={write} />));
    expect(rowsOf(container)).toEqual(Array(12).fill('add'));
    fireEvent.click(screen.getByRole('button', { name: 'Show all 20 lines' }));
    expect(rowsOf(container)).toHaveLength(20);
    expect(toolMeta(write)).toEqual({ additions: 20, deletions: 0 });
  });

  it('Write over an existing file diffs against originalFile', () => {
    const write = tool('w2', 'Write', { file_path: 'src/a.ts', content: 'one\ntwo\n' }, 'done', { result: { text: '', isError: false, structured: { originalFile: 'one\n' } } });
    expect(patchStats(editHunks(write))).toEqual({ additions: 1, deletions: 0 });
  });

  it('shows the diff card under the tool card in the transcript and the Bash output block', () => {
    const items: ChatItem[] = [
      tool('e1', 'Edit', { file_path: `${HARBOR}/src/a.ts`, old_string: 'a', new_string: 'b' }),
      tool('b1', 'Bash', { command: 'npm test' }, 'done', { result: { text: Array.from({ length: 16 }, (_, i) => `out ${i}`).join('\n'), isError: false } }),
    ];
    render(withContext(<Transcript items={items} />));
    expect(screen.getAllByTestId('tool-card')).toHaveLength(1);
    expect(screen.getAllByTestId('diff-view')).toHaveLength(1);
    const bash = screen.getByTestId('bash-output');
    expect(bash.textContent).toContain('npm test');
    expect(within(bash).getByRole('button', { name: 'Show all 16 lines' })).toBeTruthy();
  });
});

describe('continuation divider and turn chrome', () => {
  it('reads "Continued with <alias> · 18 min ago" with the alias in the account colour', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 8, 16, 12, 0) });
    const item = { kind: 'account_switch', id: 's1', fromAccountId: 'acc-claude', toAccountId: 'acc-claude-work', ts: Date.now() - 18 * 60_000, segmentIndex: 1 } as const;
    render(<ContinuationDivider item={item} />);
    const divider = screen.getByTestId('continuation-divider');
    expect(divider.getAttribute('role')).toBe('separator');
    expect(divider.textContent).toBe('Continued withclaude-work· 18 min ago');
    const alias = within(divider).getByText('claude-work');
    expect(alias.className).toContain('font-mono');
    expect(alias.getAttribute('style')).toContain('#8C7AE6');
  });

  it('notes a summary handoff and renders the summary as a collapsed card', () => {
    const items: ChatItem[] = [
      { kind: 'account_switch', id: 's1', fromAccountId: 'acc-claude', toAccountId: 'acc-claude-work', ts: Date.now(), segmentIndex: 1, handoffMode: 'summary' },
      user('h1', 'Continuing a session from another account. Handoff summary:\n\nOBJECTIVE\nShip it.', { handoffSummary: true, segmentIndex: 1 }),
    ];
    render(withContext(<Transcript items={items} />));
    expect(screen.getByTestId('continuation-divider').textContent).toContain('from a summary');
    const card = screen.getByTestId('handoff-summary');
    expect(card.textContent).not.toContain('Ship it.');
    fireEvent.click(within(card).getByRole('button', { name: /Handoff summary/ }));
    expect(card.textContent).toContain('Ship it.');
  });

  it('renders a limit item as a compact card pointing to the banner', () => {
    const focusBanner = vi.fn(() => true);
    const items: ChatItem[] = [
      { kind: 'limit', id: 'l1', ts: Date.now(), segmentIndex: 0, block: { accountId: 'acc-claude-work', kind: 'five_hour', scope: 'account', resetsAt: Date.now() + 3_600_000, observedAt: Date.now() } },
    ];
    render(
      <SessionChatProvider value={{ conversationId: 'c', cwd: HARBOR, userInitial: 'A', focusBanner }}>
        <Transcript items={items} />
      </SessionChatProvider>,
    );
    const card = screen.getByTestId('limit-card');
    expect(card.textContent).toContain('claude-work reached its session limit');
    fireEvent.click(within(card).getByRole('button', { name: /Options in the banner/ }));
    expect(focusBanner).toHaveBeenCalledOnce();
  });

  it("a limit shows once: no red CLI note next to the card, whose tooltip keeps the CLI's text", () => {
    const now = Date.now();
    const items: ChatItem[] = [
      { kind: 'system_note', id: 'n1', level: 'error', text: "You've hit your session limit · resets 3pm (UTC)", ts: now, segmentIndex: 0 },
      { kind: 'limit', id: 'l1', ts: now, segmentIndex: 0, block: { accountId: 'acc-claude-work', kind: 'five_hour', scope: 'account', resetsAt: now + 3_600_000, observedAt: now } },
    ];
    render(withContext(<Transcript items={items} />));
    expect(document.querySelector('[data-testid="system-note"][data-level="error"]')).toBeNull();
    const card = screen.getByTestId('limit-card');
    expect(card.firstElementChild!.getAttribute('title')).toBe("You've hit your session limit · resets 3pm (UTC)");
    expect(card.textContent).not.toContain('3pm (UTC)');
  });

  it("renders a local command's output note as Markdown (a heading, bold text), other notes as plain text", () => {
    const now = Date.now();
    const items: ChatItem[] = [
      { kind: 'system_note', id: 'n-out', level: 'info', text: '## Context Usage\n\n**Model:** claude-sonnet-4-6', ts: now, segmentIndex: 0, markdown: true },
      { kind: 'system_note', id: 'n-plain', level: 'info', text: '/model **sonnet**', ts: now, segmentIndex: 0 },
    ];
    render(withContext(<Transcript items={items} />));
    const [out, plain] = screen.getAllByTestId('system-note');
    expect(out!.querySelector('h3')?.textContent).toBe('Context Usage');   // Markdown renders headings small (h1/h2 → h3)
    expect(out!.querySelector('strong')?.textContent).toBe('Model:');
    expect(out!.textContent).not.toContain('##');
    expect(plain!.textContent).toBe('/model **sonnet**');
  });

  it('shows file chips for trailing @-mentions and image attachments under the message', () => {
    render(withContext(<Transcript items={[user('u1', 'Fix the layout.\n\n@src/screens/CarerHome.tsx @src/components/ShiftCard.tsx', { imageCount: 2 })]} />));
    const chips = screen.getByTestId('message-attachments');
    expect(within(chips).getByText('CarerHome.tsx')).toBeTruthy();
    expect(within(chips).getByText('ShiftCard.tsx')).toBeTruthy();
    expect(within(chips).getByText('2 images')).toBeTruthy();
    expect(screen.getByText('Fix the layout.')).toBeTruthy();
  });

  it('collapses thinking and shows the turn footer', () => {
    const items: ChatItem[] = [{ kind: 'thinking', id: 'th', text: 'Private reasoning', ts: 1, segmentIndex: 0 }, text('a', 'Answer'), result('r', { durationMs: 41_000 })];
    render(withContext(<Transcript items={items} />));
    expect(screen.queryByText('Private reasoning')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Thinking…' }));
    expect(screen.getByText('Private reasoning')).toBeTruthy();
    expect(screen.getByTestId('turn-footer').textContent).toMatch(/^41s · /);
  });

  it('windows long transcripts and loads earlier blocks on demand', async () => {
    const items: ChatItem[] = Array.from({ length: 150 }, (_, i) => user(`u${i}`, `Message ${i}`));
    render(withContext(<Transcript items={items} />));
    expect(screen.queryByText('Message 0')).toBeNull();
    expect(screen.getByText('Message 149')).toBeTruthy();
    expect(screen.getByText('Message 90')).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: /Show 60 earlier messages/ })));
    expect(screen.getByText('Message 30')).toBeTruthy();
  });
});

describe('mentions', () => {
  it('turns trailing mention lines into chips and keeps inline text', () => {
    expect(parsePrompt('See @src/a.ts inline\n\n@src/b.ts @"docs/release notes.md"')).toEqual({ text: 'See @src/a.ts inline', mentions: ['src/b.ts', 'docs/release notes.md'] });
    expect(parsePrompt('Email alex@example.com about it')).toEqual({ text: 'Email alex@example.com about it', mentions: [] });
    expect(findMentions('ping @alex and @README.md')).toEqual(['README.md']);
  });

  it('composes the prompt the composer sends', () => {
    expect(composePrompt('Fix it', ['src/a.ts', 'docs/two words.md', 'src/a.ts'])).toBe('Fix it\n\n@src/a.ts @"docs/two words.md"');
    expect(composePrompt('  Plain  ', [])).toBe('Plain');
    expect(parsePrompt(composePrompt('Fix it', ['src/a.ts'])).mentions).toEqual(['src/a.ts']);
  });
});
