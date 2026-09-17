// prompts.* for the browser mock (ARCHITECTURE §5.18): an in-memory history seeded with the user messages of the mock transcripts, kept and
// listed by the same shared rules as PromptHistory.

import type { MuxApi } from '@shared/ipc';
import type { PromptHistoryEntry } from '@shared/models';
import { historyOrder, isRepeatOf, PROMPT_HISTORY_MAX_CHARS, PROMPT_HISTORY_PER_PROJECT, promptAttachments } from '@shared/promptHistory';
import type { MockContext } from './context';

export function createPromptsMock(ctx: MockContext): MuxApi['prompts'] {
  const { data } = ctx;
  const entries: PromptHistoryEntry[] = [...data.items.entries()]
    .flatMap(([conversationId, items]) => {
      const projectId = data.conversations.find((c) => c.id === conversationId)?.projectId;
      return projectId
        ? items.flatMap((i) => (i.kind === 'user' && !i.synthetic && !i.handoffSummary && i.text.trim() ? [{ text: i.text.trim(), projectId, conversationId, at: i.ts }] : []))
        : [];
    })
    .sort((a, b) => a.at - b.at);

  return {
    history: (conversationId) => {
      const c = ctx.findConversation(conversationId);
      return ctx.reply(historyOrder(entries, c.projectId, c.id));
    },
    record: (conversationId, entry) => {
      const c = ctx.findConversation(conversationId);
      const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
      const attachments = promptAttachments(entry?.attachments);
      const next = { conversationId: c.id, text, ...(attachments ? { attachments } : {}) };
      if ((text || attachments) && text.length <= PROMPT_HISTORY_MAX_CHARS && !isRepeatOf(entries.findLast((e) => e.projectId === c.projectId), next)) {
        entries.push({ ...next, projectId: c.projectId, at: Math.max(ctx.now(), (entries.at(-1)?.at ?? 0) + 1) });
        const ofProject = entries.filter((e) => e.projectId === c.projectId);
        for (const old of ofProject.slice(0, Math.max(0, ofProject.length - PROMPT_HISTORY_PER_PROJECT))) entries.splice(entries.indexOf(old), 1);
      }
      return ctx.reply(undefined);
    },
  };
}
