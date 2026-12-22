// Badges (a short word in a box) and dots (a state at a glance). A tone is what the colour means,
// never a colour's name.

import type { ComponentProps } from "react";

export type Tone = "working" | "waiting" | "review" | "failed" | "passed" | "merged";

export function Badge({
  tone,
  ...rest
}: Omit<ComponentProps<"span">, "className"> & { tone?: Tone | "accent" }) {
  return <span {...rest} className="ui-badge" data-tone={tone} />;
}

/** Without a tone, a state that asks for nothing (stopped, unknown). "done" is hollow. */
export function Dot({
  tone,
  ...rest
}: Omit<ComponentProps<"span">, "className" | "children"> & {
  tone?: Exclude<Tone, "merged"> | "done";
}) {
  return <span {...rest} className="ui-dot" data-tone={tone} />;
}
