// The icons, by what they mean in the app. Panels name one here rather than import a drawing, so
// a change of icon is a change in this file.

import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  type LucideIcon,
  Mic,
  Palette,
  Plus,
  RotateCw,
  X,
} from "lucide-react";

const ICONS = {
  add: Plus,
  appearance: Palette,
  back: ArrowLeft,
  check: Check,
  close: X,
  collapsed: ChevronRight,
  expanded: ChevronDown,
  forward: ArrowRight,
  mic: Mic,
  more: Ellipsis,
  reload: RotateCw,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** Decoration for screen readers: the control around it carries the name. */
export function Icon({ name, size = "md" }: { name: IconName; size?: "sm" | "md" }) {
  const Drawing = ICONS[name];
  return <Drawing className="ui-icon" data-size={size} data-icon={name} aria-hidden />;
}
