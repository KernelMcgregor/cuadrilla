// A section of Source control's sidebar, as docs/design/44-source-by-task.png draws it: a card with
// a head that folds it, and what your checkout or a chat's worktree has in each repository.

import { type ReactNode, useState } from "react";

import { Icon } from "../design/Icon";
import { Menu, type MenuItem } from "../design/Menu";

export const count = (many: number, one: string) => `${many} ${many === 1 ? one : `${one}s`}`;

export function Section({
  title,
  mark,
  about,
  counts,
  open,
  onFold,
  menu,
  action,
  keep = false,
  children,
}: {
  title: string;
  /** Before the title: whose it is, or its state. */
  mark: ReactNode;
  /** Under the title. */
  about: string;
  counts: string;
  open: boolean;
  onFold(open: boolean): void;
  /** What can be done with it, also on a right-click. */
  menu?: MenuItem[];
  /** At the head's end, while it is open. */
  action?: ReactNode;
  /** What it holds goes on reading while it is folded. */
  keep?: boolean;
  children: ReactNode;
}) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <section className="source-task" aria-label={title} data-open={open}>
      <header
        onContextMenu={(event) => {
          if (menu === undefined) return;
          event.preventDefault();
          setMenuAt({ x: event.clientX, y: event.clientY });
        }}
      >
        <button type="button" className="fold" aria-expanded={open} onClick={() => onFold(!open)}>
          <Icon name="collapsed" size="sm" />
          {mark}
          <span className="words">
            <span className="title" title={title}>
              {title}
            </span>
            <span className="about" title={about}>
              {about}
            </span>
          </span>
          <span className="counts">{counts}</span>
        </button>
        {menu !== undefined && (
          <span className="more">
            <Menu label={`Actions for ${title}`} items={menu} at={menuAt} />
          </span>
        )}
        {open && action}
      </header>
      {(open || keep) && (
        <div className="source-task-body" hidden={!open}>
          {children}
        </div>
      )}
    </section>
  );
}

/** What a section has in one repository, under its name in a folder that holds several. */
export function RepoGroup({
  repo,
  branch,
  children,
}: {
  repo?: string;
  /** Your checkout's branch there. */
  branch?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="source-repo" role={repo === undefined ? undefined : "group"} aria-label={repo}>
      {(repo !== undefined || branch !== undefined) && (
        <div className="source-repo-head">
          {repo !== undefined && (
            <>
              <Icon name="folder" size="sm" />
              <span className="name">{repo}</span>
            </>
          )}
          {branch}
        </div>
      )}
      {children}
    </div>
  );
}
