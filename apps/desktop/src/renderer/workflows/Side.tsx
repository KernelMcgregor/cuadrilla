// The Workflows view's sidebar on two of its pages, with the way to the third (Skills and tools,
// skills/SkillsPage.tsx, has its own): Workflows or Roles, then where each one listed comes from, with
// how many, and what the page adds under it. Beside the editor (`list`), the workflows themselves.

import type { ReactNode } from "react";

import { List, ListRow } from "../design/List";
import { Segmented } from "../design/Segmented";
import { countSources, SOURCES, type Source } from "./library";
import type { Origin } from "./workflows";

export type Page = "workflows" | "roles" | "skills";

/** The view's pages. */
export const PAGES = [
  ["workflows", "Workflows"],
  ["roles", "Roles"],
  ["skills", "Skills and tools"],
] as const;

/** In the sidebar, which is narrow. */
const SHORT = PAGES.map(([page, title]) => [page, page === "skills" ? "Skills" : title] as const);

export interface PageProps {
  page: Page;
  onPage(page: Page): void;
}

export function Side({
  page,
  onPage,
  rows,
  source,
  onSource,
  list,
  children,
}: PageProps & {
  rows: readonly { origin: Origin }[];
  source: Source;
  onSource(source: Source): void;
  /** What shows in place of the sources. */
  list?: ReactNode;
  children?: ReactNode;
}) {
  const counts = countSources(rows);
  return (
    <aside className="workflows-side" aria-label={page === "roles" ? "Role sources" : "Workflow sources"}>
      <h2 id="view-workflows">Workflows</h2>
      <Segmented label="Page" options={SHORT} value={page} onChange={onPage} />
      {list ?? <List label="Sources">
        {SOURCES.map(([id, title]) => (
          <ListRow
            key={id}
            title={title}
            meta={counts[id]}
            selected={source === id}
            onClick={() => onSource(id)}
          />
        ))}
      </List>}
      {children}
    </aside>
  );
}
