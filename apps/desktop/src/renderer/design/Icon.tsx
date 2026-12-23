// The icons, by what they mean in the app. Panels name one here rather than import a drawing, so
// a change of icon is a change in this file.

import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Ellipsis,
  FileText,
  Folder,
  GitBranch,
  Inbox,
  type LucideIcon,
  MessageSquare,
  Mic,
  Moon,
  NotebookText,
  Plus,
  RotateCw,
  Search,
  Settings,
  SquareTerminal,
  Workflow,
  X,
} from "lucide-react";

const ICONS = {
  add: Plus,
  back: ArrowLeft,
  chats: MessageSquare,
  check: Check,
  close: X,
  collapsed: ChevronRight,
  command: SquareTerminal,
  expanded: ChevronDown,
  file: FileText,
  folder: Folder,
  forward: ArrowRight,
  inbox: Inbox,
  issues: CircleDot,
  memory: NotebookText,
  mic: Mic,
  more: Ellipsis,
  overnight: Moon,
  reload: RotateCw,
  search: Search,
  send: ArrowUp,
  settings: Settings,
  source: GitBranch,
  usage: ChartColumn,
  workflows: Workflow,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** Decoration for screen readers: the control around it carries the name. */
export function Icon({ name, size = "md" }: { name: IconName; size?: "sm" | "md" }) {
  const Drawing = ICONS[name];
  return <Drawing className="ui-icon" data-size={size} data-icon={name} aria-hidden />;
}
