// The tool icons, mapped exactly as the renderer's ToolCard maps them (DESIGN §4), from lucide's per-icon entry points.
//
// Per-icon subpaths, never the barrel: `lucide-react-native` exports about fifteen hundred icons and importing the index puts
// every one of them in the bundle. The tabs layout already follows this rule; so does this.

import AppWindowMac from 'lucide-react-native/icons/app-window-mac';
import Ban from 'lucide-react-native/icons/ban';
import Bot from 'lucide-react-native/icons/bot';
import Check from 'lucide-react-native/icons/check';
import CircleAlert from 'lucide-react-native/icons/circle-alert';
import CircleX from 'lucide-react-native/icons/circle-x';
import ClipboardList from 'lucide-react-native/icons/clipboard-list';
import FilePen from 'lucide-react-native/icons/file-pen';
import FilePlus from 'lucide-react-native/icons/file-plus';
import FileSearch from 'lucide-react-native/icons/file-search';
import FolderSearch from 'lucide-react-native/icons/folder-search';
import Globe from 'lucide-react-native/icons/globe';
import Hourglass from 'lucide-react-native/icons/hourglass';
import Info from 'lucide-react-native/icons/info';
import ListChecks from 'lucide-react-native/icons/list-checks';
import MessageCircleQuestionMark from 'lucide-react-native/icons/message-circle-question-mark';
import NotebookPen from 'lucide-react-native/icons/notebook-pen';
import Plug from 'lucide-react-native/icons/plug';
import Search from 'lucide-react-native/icons/search';
import SquareTerminal from 'lucide-react-native/icons/square-terminal';
import TriangleAlert from 'lucide-react-native/icons/triangle-alert';
import Wrench from 'lucide-react-native/icons/wrench';
import type { LucideIcon } from 'lucide-react-native';

import { isAgentBrowserTool } from '@shared/browser';
import { isChromeTool } from '@shared/chrome';
import { parseMcpName } from '@shared/transcript/tools';

const ICONS: Readonly<Record<string, LucideIcon>> = {
  Read: FileSearch, Grep: Search, Glob: FolderSearch, Edit: FilePen, MultiEdit: FilePen, Write: FilePlus, NotebookEdit: NotebookPen,
  Bash: SquareTerminal, WebFetch: Globe, WebSearch: Globe, Task: Bot, Agent: Bot, TodoWrite: ListChecks, TaskCreate: ListChecks,
  TaskUpdate: ListChecks, ExitPlanMode: ClipboardList, AskUserQuestion: MessageCircleQuestionMark,
};

export function toolIcon(name: string): LucideIcon {
  if (isChromeTool(name) || isAgentBrowserTool(name)) return AppWindowMac;
  return ICONS[name] ?? (parseMcpName(name) ? Plug : Wrench);
}

export const NOTE_ICON: Readonly<Record<'info' | 'warn' | 'error', LucideIcon>> = { info: Info, warn: TriangleAlert, error: CircleAlert };

export { Ban, Check, CircleX, Hourglass };
export type { LucideIcon };
