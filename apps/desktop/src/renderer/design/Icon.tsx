// The icons, by what they mean in the app. Panels name one here rather than import a drawing, so
// a change of icon is a change in this file.

import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Ellipsis,
  File,
  FileText,
  Folder,
  GitPullRequest,
  Inbox,
  type LucideIcon,
  MessageSquare,
  Mic,
  Minus,
  Moon,
  MousePointer2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Search,
  Settings,
  Split,
  SquareTerminal,
  Terminal,
  Trash2,
  Undo2,
  User,
  X,
} from "lucide-react";

import { Bars, Branches, Merge, Note, Steps, Target } from "./drawings";

const ICONS = {
  add: Plus,
  back: ArrowLeft,
  branch: Split,
  chats: MessageSquare,
  check: Check,
  close: X,
  collapsed: ChevronRight,
  command: SquareTerminal,
  delete: Trash2,
  document: File,
  expanded: ChevronDown,
  file: FileText,
  folder: Folder,
  forward: ArrowRight,
  inbox: Inbox,
  issues: Target,
  memory: Note,
  merge: Merge,
  mic: Mic,
  more: Ellipsis,
  overnight: Moon,
  page: File,
  parallel: Columns2,
  prompt: Terminal,
  pick: MousePointer2,
  pull: GitPullRequest,
  reload: RotateCw,
  remove: Minus,
  rename: Pencil,
  repeat: RotateCcw,
  restore: ArchiveRestore,
  run: Play,
  search: Search,
  send: ArrowUp,
  settings: Settings,
  source: Branches,
  stash: Archive,
  undo: Undo2,
  usage: Bars,
  workflows: Steps,
  you: User,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** Decoration for screen readers: the control around it carries the name. */
export function Icon({ name, size = "md" }: { name: IconName; size?: "sm" | "md" }) {
  const Drawing = ICONS[name];
  return <Drawing className="ui-icon" data-size={size} data-icon={name} aria-hidden />;
}
