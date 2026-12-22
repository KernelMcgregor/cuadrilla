// The icons, by what they mean in the app. Panels name one here rather than import a drawing, so
// a change of icon is a change in this file.

import {
  ArrowLeft,
  ArrowRight,
  ChartColumn,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Ellipsis,
  Folder,
  GitBranch,
  Inbox,
  type LucideIcon,
  MessageSquare,
  Mic,
  NotebookText,
  Plus,
  RotateCw,
  Settings,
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
  expanded: ChevronDown,
  folder: Folder,
  forward: ArrowRight,
  inbox: Inbox,
  issues: CircleDot,
  memory: NotebookText,
  mic: Mic,
  more: Ellipsis,
  reload: RotateCw,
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
