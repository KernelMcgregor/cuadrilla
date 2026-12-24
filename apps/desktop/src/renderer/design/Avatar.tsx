// An agent at a glance: its initial on its colour. The colour is its place in the chat's team:
// the lead's is graphite, and its workers take the others in turn.

export function Avatar({
  name,
  seat = 0,
  size = "md",
}: {
  name: string;
  /** Its place in the team, the lead's 0. */
  seat?: number;
  size?: "xs" | "sm" | "md" | "lg";
}) {
  const colour = seat === 0 ? 0 : ((seat - 1) % 4) + 1;
  return (
    <span className="ui-avatar" data-seat={colour} data-size={size} aria-hidden="true">
      {/^w(?:orker)?[ -]?(\d)$/i.exec(name)?.[1] ?? name.slice(0, 1).toUpperCase()}
    </span>
  );
}
