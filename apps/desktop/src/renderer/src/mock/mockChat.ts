// Scripted conversation content for the mock backend (docs/ARCHITECTURE.md §1: src/mock/mockChat.ts).
// Placeholder data only (DESIGN.md "Carer home layout pass" session in Harbor). Static items; the renderer-foundation step may
// replace this with scripted frame playback through the shared reducer.

import type { ChatItem } from '@shared/chat';

export const MOCK_ACCOUNT_IDS = {
  claude: 'acc-claude',
  work: 'acc-claude-work',
  client: 'acc-claude-client',
  ops: 'acc-claude-ops',
} as const;

const MIN = 60_000;

/** "Carer home layout pass": segment 0 on claude, continued on claude-work 18 minutes ago (segment 1), which is now limited. */
export function mockCarerHomeItems(now: number): ChatItem[] {
  const t = (minutesAgo: number) => now - minutesAgo * MIN;
  return [
    { kind: 'user', id: 'u-1', text: 'Plan the carer home layout pass and track it as tasks.', ts: t(64), segmentIndex: 0 },
    {
      kind: 'tool_use', id: 'msg_01:0', toolUseId: 'toolu_todo_1', name: 'TodoWrite', status: 'done', ts: t(63), segmentIndex: 0,
      input: {
        todos: [
          { content: 'Extract Avatar component from ShiftCard', activeForm: 'Extracting Avatar component', status: 'completed' },
          { content: 'Add compact breakpoint to theme/spacing', activeForm: 'Adding compact breakpoint', status: 'completed' },
          { content: 'Fix carer home header overlap', activeForm: 'Fixing carer home header overlap', status: 'in_progress' },
          { content: 'Update CarerHome snapshot tests', activeForm: 'Updating CarerHome snapshot tests', status: 'pending' },
        ],
      },
      result: { text: 'Todos updated', isError: false },
    },
    // Two commands Claude ran in the background (backgroundMock's shells, TF 5.8): a preview server Claude Code has since stopped at its
    // background time limit, and the dev server, about 4 minutes from its own.
    bgBash(t(52), 'msg_01:1', 'toolu_shell_2', 'bpreview1', 'npm run preview', 'Serve the preview build'),
    bgBash(t(26), 'msg_01:2', 'toolu_shell_1', 'bdevsrv01', 'npm run dev', 'Start the dev server'),
    {
      kind: 'account_switch', id: 'switch-1', fromAccountId: MOCK_ACCOUNT_IDS.claude, toAccountId: MOCK_ACCOUNT_IDS.work,
      cacheCreationTokens: 38_120, handoffMode: 'full_history', ts: t(18), segmentIndex: 1,
    },
    {
      kind: 'user', id: 'u-2', ts: t(18), segmentIndex: 1,
      text: 'Pick up where we left off — the carer home header still overlaps the shift card on smaller windows. Fix the layout and keep the greeting aligned with the avatar.',
    },
    {
      kind: 'assistant_text', id: 'msg_02:0', messageId: 'msg_02', ts: t(17), segmentIndex: 1,
      text: "The header uses a fixed height with absolute positioning, so the avatar pushes the greeting over the shift card once the window drops below 900px. I'll make it a flex row and let the greeting truncate.",
    },
    {
      kind: 'tool_use', id: 'msg_02:1', toolUseId: 'toolu_read_1', name: 'Read', status: 'done', ts: t(17), segmentIndex: 1,
      input: { file_path: '/Users/alex/Projects/harbor/src/screens/CarerHome.tsx' },
      result: { text: '142 lines', isError: false },
    },
    {
      kind: 'tool_use', id: 'msg_02:2', toolUseId: 'toolu_grep_1', name: 'Grep', status: 'done', ts: t(16), segmentIndex: 1,
      input: { pattern: 'styles.header', path: 'src' },
      result: { text: 'src/screens/CarerHome.tsx\nsrc/screens/ShiftDetail.tsx\nsrc/components/ShiftCard.tsx', isError: false },
    },
    {
      kind: 'tool_use', id: 'msg_02:3', toolUseId: 'toolu_edit_1', name: 'Edit', status: 'done', ts: t(15), segmentIndex: 1,
      input: {
        file_path: '/Users/alex/Projects/harbor/src/screens/CarerHome.tsx',
        old_string: '  <View style={styles.header}>\n    <Text style={styles.greeting}>Good morning</Text>',
        new_string: '  <View style={[styles.header, compact && styles.compact]}>\n    <Avatar size={40} source={carer.photo} />\n    <Text style={styles.greeting} numberOfLines={1}>',
      },
      result: { text: 'The file has been updated.', isError: false },
    },
    {
      kind: 'assistant_text', id: 'msg_03:0', messageId: 'msg_03', ts: t(14), segmentIndex: 1,
      text: 'Header is now a flex row with a 12px gap, and the greeting truncates instead of wrapping. Want me to run the snapshot tests?',
    },
    { kind: 'turn_result', id: 'result-3', durationMs: 41_200, costUsd: 0.21, isError: false, ts: t(14), segmentIndex: 1 },
    {
      kind: 'limit', id: 'limit-1', ts: t(2), segmentIndex: 1,
      block: { accountId: MOCK_ACCOUNT_IDS.work, kind: 'five_hour', scope: 'account', resetsAt: now + 72 * MIN, observedAt: t(2), message: "You've hit your session limit" },
    },
  ];
}

/** A `run_in_background` Bash call and its result: the CLI's launch line, with the task it started (`backgroundTaskId`). */
function bgBash(ts: number, id: string, toolUseId: string, taskId: string, command: string, description: string): ChatItem {
  const text = `Command running in background with ID: ${taskId}. Output is being written to: /private/tmp/claude-501/-Users-alex-Projects-harbor/`
    + `00000000-0000-4000-9000-000000000001/tasks/${taskId}.output. You will be notified when it completes. To check interim output, use Read on that file path.`;
  return {
    kind: 'tool_use', id, toolUseId, name: 'Bash', status: 'done', ts, segmentIndex: 0,
    input: { command, description, run_in_background: true },
    result: { text, isError: false, structured: { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: taskId } },
  };
}

/** A one-exchange transcript for the other sample sessions. */
export function mockShortItems(now: number, prompt: string, reply: string, minutesAgo: number): ChatItem[] {
  const ts = now - minutesAgo * MIN;
  return [
    { kind: 'user', id: `u-${minutesAgo}`, text: prompt, ts, segmentIndex: 0 },
    { kind: 'assistant_text', id: `msg_${minutesAgo}:0`, messageId: `msg_${minutesAgo}`, text: reply, ts: ts + 30_000, segmentIndex: 0 },
    { kind: 'turn_result', id: `result-${minutesAgo}`, durationMs: 12_400, costUsd: 0.04, isError: false, ts: ts + 30_000, segmentIndex: 0 },
  ];
}
