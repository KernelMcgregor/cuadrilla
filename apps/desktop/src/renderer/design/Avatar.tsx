// An agent's square: the first letter of its name on its own colour (tokens.css, --agent-N).

/** The colours besides the lead's. */
export const LOOKS = 6;

export function Avatar({
  name,
  look,
  size = "md",
  named = false,
}: {
  name: string;
  /** 0 for the lead, then 1 to LOOKS. Null for you, in the accent. */
  look: number | null;
  size?: "sm" | "md";
  /** Nothing beside it says the name, so it says it itself. */
  named?: boolean;
}) {
  const says = named ? { role: "img", "aria-label": name, title: name } : { "aria-hidden": true };
  return (
    <span {...says} className="ui-avatar" data-look={look ?? "you"} data-size={size}>
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}
