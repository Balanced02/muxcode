// What a card says about a request, in the transcript's own words (DESIGN §6.1, PermissionPrompt.tsx).
//
// Every string below comes from `@shared/transcript/tools` or from the request itself, and the order of the fallbacks is the
// desktop's, line for line: a card that named a tool differently from the row it will become would make the owner check twice.
//
// Pure TypeScript: no React, no React Native, so the wording is what the tests assert.

import { isAgentBrowserTool } from '@shared/browser';
import type { ChatItem } from '@shared/chat';
import { isChromeTool } from '@shared/chrome';
import { plural } from '@shared/format';
import type { PermissionRequest } from '@shared/models';
import { inputOf, relativePath, toolTarget, toolVerb, type ToolItem } from '@shared/transcript/tools';

/** A pending request as a tool item, so the transcript's helpers — target, verb, diff hunks — apply to it unchanged. */
export function asToolItem(request: PermissionRequest): ToolItem {
  return {
    kind: 'tool_use',
    id: request.requestId,
    toolUseId: request.toolUseId,
    name: request.toolName,
    input: request.input,
    status: 'running',
    ts: 0,
    segmentIndex: 0,
  };
}

/**
 * The tool as the card names it. Claude in Chrome sends bare tool names ("navigate", TF 5.13) so the card says Chrome, and the
 * agent browser's tools read "Browser", exactly as their transcript rows do.
 */
export function requestVerb(request: PermissionRequest): string {
  if (isChromeTool(request.toolName)) return 'Chrome';
  if (isAgentBrowserTool(request.toolName)) return 'Browser';
  return request.displayName ?? toolVerb(asToolItem(request));
}

/**
 * The card's heading: the CLI's own title when it sent one, else the tool as the card names it — "Bash", "Edit", "Chrome".
 *
 * The bare name, not a sentence: the phone canvas heads the card with the tool and lets the two buttons under it ask the
 * question, and "Allow Claude to use Bash?" over a row that already says Allow and Deny is the same question asked twice.
 */
export function requestTitle(request: PermissionRequest): string {
  return request.title?.trim() || requestVerb(request);
}

/** The line under the heading: the CLI's description, its reason for asking, or the call's own `description` input. */
export function requestDetail(request: PermissionRequest): string | undefined {
  const input = inputOf(asToolItem(request));
  const detail =
    request.description?.trim() ||
    request.decisionReason?.trim() ||
    (typeof input.description === 'string' ? input.description.trim() : '');
  return detail || undefined;
}

/** The mono target beside the verb: "9 files", the blocked path, or the call's own path, pattern, command or URL. */
export function requestTarget(request: PermissionRequest, cwd?: string): string {
  if (request.paths?.length) return plural(request.paths.length, 'file');
  if (request.blockedPath) return relativePath(request.blockedPath, cwd);
  return toolTarget(asToolItem(request), cwd);
}

/**
 * The command a Bash call would run, in full.
 *
 * The desktop clips its preview at 4 000 characters; the phone does not clip at all. §3.4 asks for hold-to-allow "with the full,
 * never-truncated command visible", and a held button over an elided command is a worse bargain than a tap over a whole one.
 */
export function requestCommand(request: PermissionRequest): string {
  const command = inputOf(asToolItem(request)).command;
  return typeof command === 'string' ? command : '';
}

/** The files a call names, each in full: an agent browser upload, where the target row would truncate all but the first. */
export function requestPaths(request: PermissionRequest, cwd?: string): string[] {
  return (request.paths ?? []).map((p) => relativePath(p, cwd));
}

/** The plan Claude wrote right before ExitPlanMode: the newest non-empty assistant text (the tool input carries no plan). */
export function latestPlanText(items: readonly ChatItem[] | undefined): string {
  if (!items) return '';
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === 'assistant_text' && item.text.trim()) return item.text;
  }
  return '';
}
