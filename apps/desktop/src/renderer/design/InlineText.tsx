// A line of someone's text with its `code` and **bold** shown as such; everything else is text
// (React escapes it), so nothing in it becomes markup.

import type { ReactNode } from "react";

export function InlineText({ text }: { text: string }): ReactNode {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((part, n) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 1) {
      return <code key={n}>{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 3) {
      return <strong key={n}>{part.slice(2, -2)}</strong>;
    }
    return part;
  });
}
