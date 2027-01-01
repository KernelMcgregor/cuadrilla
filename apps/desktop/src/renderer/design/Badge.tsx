// Badges (a short word in a box) and dots (a state at a glance). A tone is what the colour means,
// never a colour's name.

import type { AnimationEvent, ComponentProps } from "react";

export type Tone = "working" | "waiting" | "review" | "failed" | "passed" | "merged";

export function Badge({
  tone,
  ...rest
}: Omit<ComponentProps<"span">, "className"> & { tone?: Tone | "accent" }) {
  return <span {...rest} className="ui-badge" data-tone={tone} />;
}

/** Every dot's pulse counts from the same moment: they dip together, and between two dips nothing is
 *  drawn (docs/design/motion.md). */
function inStep({ currentTarget }: AnimationEvent<HTMLElement>) {
  for (const animation of currentTarget.getAnimations()) {
    if (animation instanceof CSSAnimation) animation.startTime = 0;
  }
}

/** Without a tone, a state that asks for nothing (stopped, unknown). "done" is hollow. */
export function Dot({
  tone,
  pulses = false,
  ...rest
}: Omit<ComponentProps<"span">, "className" | "children"> & {
  tone?: Exclude<Tone, "merged"> | "done";
  /** Of an agent, a chat or a run: it pulses while that works. A service's or a terminal's doesn't. */
  pulses?: boolean;
}) {
  return (
    <span
      {...rest}
      className="ui-dot"
      data-tone={tone}
      data-pulses={pulses || undefined}
      onAnimationStart={pulses ? inStep : undefined}
    />
  );
}
