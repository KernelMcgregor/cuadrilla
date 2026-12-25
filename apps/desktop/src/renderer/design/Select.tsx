// A native select with the design's own mark at its end.

import type { ComponentProps } from "react";

export function Select(props: Omit<ComponentProps<"select">, "className">) {
  return (
    <span className="ui-select">
      <select {...props} />
      <span className="mark" aria-hidden />
    </span>
  );
}
