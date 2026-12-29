// A list of rows to pick from: a title, a second line, something before and something after.

import type { ComponentProps, ReactNode } from "react";

import { useListMotion } from "./motion";

/** A plain list whose rows come and go: a new one fades in, and the others slide to their places. */
export function Rows(props: Omit<ComponentProps<"ul">, "ref">) {
  return <ul {...props} ref={useListMotion<HTMLUListElement>()} />;
}

export function List({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <Rows className="ui-list" aria-label={label}>
      {children}
    </Rows>
  );
}

export function ListRow({
  title,
  detail,
  leading,
  meta,
  selected = false,
  actions,
  below,
  ...rest
}: Omit<ComponentProps<"button">, "title" | "children" | "className"> & {
  title: string;
  detail?: ReactNode;
  /** Before the text, such as a Dot. */
  leading?: ReactNode;
  /** At the end of the row, such as a time. */
  meta?: ReactNode;
  selected?: boolean;
  /** Beside the row, such as its Menu. */
  actions?: ReactNode;
  /** Under the row, such as what went wrong with it. */
  below?: ReactNode;
}) {
  return (
    <li className="ui-list-item">
      <button
        type="button"
        {...rest}
        className="ui-list-row"
        aria-current={selected ? "true" : undefined}
      >
        {leading}
        <span className="ui-list-text">
          <span className="ui-list-title">{title}</span>
          {detail !== undefined && <span
              className="ui-list-detail"
              title={typeof detail === "string" ? detail : undefined}
            >{detail}</span>}
        </span>
        {meta !== undefined && <span className="ui-list-meta">{meta}</span>}
      </button>
      {actions}
      {below}
    </li>
  );
}
