// A folder's window, in fixed parts (ADR 0013, ADR 0015): the top bar, the left bar with its
// views, and the status bar. Chats has a sidebar and tabs; every other view fills the main area.
// What is open, and the sidebar's width, are saved per folder.

import { useState, type ReactNode } from "react";

import type { Folder } from "../../main/folders";
import type { PreviewTab } from "../../main/previews";
import { ChatList } from "../chats/ChatList";
import { Button, IconButton } from "../design/Button";
import { Icon } from "../design/Icon";
import { Tab, Tabs } from "../design/Tabs";
import { previewShown } from "../preview/shown";
import { usePreviewTabs } from "../preview/usePreviewTabs";
import { SettingsDialog } from "../settings/SettingsDialog";
import type { LiveState } from "../tasks/state";
import { TasksPanel } from "../tasks/TasksPanel";
import { useLiveState } from "../tasks/useLiveState";
import { DraftsContext, useDraft } from "./drafts";
import { resize, showTab, showView, TAB_IDS, VIEW_IDS, type Layout, type TabId } from "./model";
import { RevealContext } from "./reveal";
import { Splitter } from "./Splitter";
import { TopBar } from "./TopBar";
import { useSavedLayout } from "./useSavedLayout";
import { TABS, TOOLS, VIEWS, type ToolId } from "./views";

/** Views that stay as they were left, filters and unsaved edits included, once opened. */
const KEPT: readonly ToolId[] = ["issues", "memory", "workflows", "usage"];

export function Shell({ folder, statusBar }: { folder: Folder; statusBar: ReactNode }) {
  const [layout, update] = useSavedLayout(folder.path);
  const { state } = useLiveState();
  const previews = usePreviewTabs();
  const [settings, setSettings] = useState(false);
  const [drafts] = useState(() => new Map<string, unknown>());
  const reveal = (tab: TabId) => update((current) => showTab(current, tab));

  return (
    <DraftsContext.Provider value={drafts}>
      <RevealContext.Provider value={reveal}>
        <div className="app">
          <TopBar folder={folder} state={state} />
          {layout === null ? (
            <p className="placeholder loading">Loading the layout…</p>
          ) : (
            <div className="shell" data-testid="shell">
              <nav className="leftbar" aria-label="Views">
                {VIEW_IDS.map((id) => (
                  <IconButton
                    key={id}
                    icon={VIEWS[id].icon}
                    label={VIEWS[id].title}
                    aria-current={id === layout.view ? "page" : undefined}
                    onClick={() => update((current) => showView(current, id))}
                  />
                ))}
                <IconButton
                  className="leftbar-end"
                  icon="settings"
                  label="Settings"
                  onClick={() => setSettings(true)}
                />
              </nav>
              {layout.view === "chats" && (
                <Chats
                  layout={layout}
                  state={state}
                  previews={previews}
                  onTab={reveal}
                  onResize={(px) => update((current) => resize(current, px))}
                />
              )}
              <Tools layout={layout} state={state} />
            </div>
          )}
          {statusBar}
          {settings && <SettingsDialog onClose={() => setSettings(false)} />}
        </div>
      </RevealContext.Provider>
    </DraftsContext.Provider>
  );
}

/** A folder without Git has no branches and no pull requests (ADR 0015). */
const withoutGit = (state: LiveState | null) =>
  state?.projects.some((project) => project.git === false) ?? false;

/** The Chats view: the chats and their agents in the sidebar, and the tabs. */
function Chats({
  layout,
  state,
  previews,
  onTab,
  onResize,
}: {
  layout: Layout;
  state: LiveState | null;
  previews: PreviewTab[];
  onTab(tab: TabId): void;
  onResize(px: number): void;
}) {
  const applies: Partial<Record<TabId, boolean>> = {
    preview: previewShown(state, previews),
    pr: !withoutGit(state),
  };
  const tabs = TAB_IDS.filter((id) => applies[id] ?? true);
  // The saved tab stays saved while it doesn't apply: it comes back with what it shows.
  const active = tabs.includes(layout.tab) ? layout.tab : tabs[0];

  return (
    <>
      <section className="sidebar" aria-label="Chats" style={{ width: layout.sidebar }}>
        <ChatList />
        <Agents />
      </section>
      <Splitter width={layout.sidebar} onResize={onResize} />
      <main className="main">
        <Tabs label="Chat tabs">
          {tabs.map((id) => (
            <Tab
              key={id}
              id={`tab-${id}`}
              selected={id === active}
              aria-controls="chat-panel"
              onClick={() => onTab(id)}
            >
              {TABS[id].title}
            </Tab>
          ))}
        </Tabs>
        <div className="tabpanel" role="tabpanel" id="chat-panel" aria-label={TABS[active].title}>
          {TABS[active].body}
        </div>
      </main>
    </>
  );
}

/** The agent tree, folded until you open it; it stays as you left it. */
function Agents() {
  const [open, setOpen] = useDraft("agents-open", false);
  return (
    <section className="sidebar-agents" aria-label="Agents">
      <h2>
        <Button variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? "expanded" : "collapsed"} size="sm" />
          Agents
        </Button>
      </h2>
      {open && <TasksPanel />}
    </section>
  );
}

/** The other views: the open one, and the kept ones opened before it, hidden. */
function Tools({ layout, state }: { layout: Layout; state: LiveState | null }) {
  const [opened, setOpened] = useState<readonly ToolId[]>([]);
  const view = layout.view === "chats" ? null : layout.view;
  if (view !== null && KEPT.includes(view) && !opened.includes(view)) {
    setOpened([...opened, view]);
  }
  const ids = Object.keys(TOOLS) as ToolId[];

  return ids
    .filter((id) => id === view || opened.includes(id))
    .map((id) => (
      <main key={id} className="main" aria-labelledby={`view-${id}`} hidden={id !== view}>
        <h2 id={`view-${id}`}>{VIEWS[id].title}</h2>
        <div className="view-body">
          {id === "source" && withoutGit(state) ? (
            <p className="placeholder">This folder has no Git, so it has no branches to show.</p>
          ) : (
            TOOLS[id]
          )}
        </div>
      </main>
    ));
}
