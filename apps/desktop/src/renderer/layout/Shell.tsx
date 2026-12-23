// A folder's window, in fixed parts (ADR 0013, ADR 0015): the top bar, the left bar with its
// views, and the status bar. Chats has a sidebar and tabs; every other view fills the main area.
// What is open, and the sidebar's width, are saved per folder. The command palette (⌘K) opens
// things in their view or tab, or in one pane beside the main area; what it opened is not saved.
// The Chats view's tabs are the open chat's: the Shell works it out and gives it to them.

import { useContext, useEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import type { Folder } from "../../main/folders";
import type { GitHead } from "../../main/git";
import type { PreviewTab } from "../../main/previews";
import type { ListedIssue } from "../../main/trackers";
import { ChangesContext, totals, useReadChanges } from "../changes/changes";
import { ChatList } from "../chats/ChatList";
import { NewChat } from "../chats/NewChat";
import { closeNewChat, openNewChat, useNewChat } from "../chats/newChatStore";
import { OpenChatContext, useSelectedChat, type OpenChat } from "../chats/open";
import { Button, IconButton } from "../design/Button";
import { Counts } from "../design/Counts";
import { Icon } from "../design/Icon";
import { Menu } from "../design/Menu";
import { Tab, Tabs } from "../design/Tabs";
import { Beside, targetTitle } from "../palette/Beside";
import { FileView } from "../palette/FileView";
import { isNewChatKey, isPaletteKey, isSettingsKey } from "../palette/keys";
import { Palette } from "../palette/Palette";
import type { Item, Target } from "../palette/search";
import { chatPlan } from "../plan/selection";
import { previewShown } from "../preview/shown";
import { usePreviewTabs } from "../preview/usePreviewTabs";
import { selectAgent, useSelectedAgent } from "../session/selection";
import { SECTION_TITLES, SettingsDialog, type SectionTitle } from "../settings/SettingsDialog";
import type { LiveState } from "../tasks/state";
import { TasksPanel } from "../tasks/TasksPanel";
import { useLiveState } from "../tasks/useLiveState";
import { useTeam } from "../team/team";
import { DraftsContext, useDraft } from "./drafts";
import {
  addTab,
  resize,
  showTab,
  showView,
  TAB_IDS,
  VIEW_IDS,
  type Layout,
  type TabId,
} from "./model";
import { RevealContext } from "./reveal";
import { Splitter } from "./Splitter";
import { TopBar } from "./TopBar";
import { useHead } from "./useHead";
import { useSavedLayout } from "./useSavedLayout";
import { TABS, TOOLS, VIEWS, type Opened, type ToolId, type ViewActions } from "./views";

/** Views that stay as they were left, filters and unsaved edits included, once opened. */
const KEPT: readonly ToolId[] = ["issues", "memory", "workflows", "usage"];

export function Shell({ folder, statusBar }: { folder: Folder; statusBar: ReactNode }) {
  const [layout, update] = useSavedLayout(folder.path);
  const { state, running, starts } = useLiveState();
  const head = useHead(state);
  const previews = usePreviewTabs();
  const [settings, setSettings] = useState<SectionTitle | null>(null);
  const [palette, setPalette] = usePalette();
  const [file, setFile] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened>({});
  const [beside, setBeside] = useState<Target | null>(null);
  const [drafts] = useState(() => new Map<string, unknown>());
  const reveal = (tab: TabId) => {
    closeNewChat();
    update((current) => showTab(current, tab));
  };
  const chat = useSelectedChat(state);
  const changes = useReadChanges(
    chat,
    starts,
    layout?.view === "chats" && layout.tab === "changes",
  );
  const agents = useTeam(useSelectedAgent(), state, starts)?.team.length ?? 0;
  const applies = tabsThatApply(chat, state, head, previews, file, agents);
  const tabs = TAB_IDS.filter(
    (id) => applies.includes(id) || (id !== "file" && layout?.added.includes(id)),
  );
  const newChat = (issue: ListedIssue | null = null, workflow: string | null = null) => {
    openNewChat(issue, workflow);
    update((current) => showView(current, "chats"));
  };
  useNewChatKey(() => newChat());
  useSettingsKey(() => setSettings((open) => open ?? SECTION_TITLES[0]));

  function openTarget(target: Target) {
    switch (target.kind) {
      case "chat":
        selectAgent(target.id);
        return reveal("chat");
      case "file":
        setFile(target.path);
        return reveal("file");
      case "workflow":
        setOpened((now) => ({ ...now, workflow: { ...target } }));
        return update((current) => showView(current, "workflows"));
      case "memory":
        setOpened((now) => ({ ...now, memory: { ...target } }));
        return update((current) => showView(current, "memory"));
    }
  }

  const command = (title: string, icon: Item["icon"], run: () => void): Item => ({
    key: `command:${title}`,
    group: "Commands",
    icon,
    title,
    action: { kind: "command", run },
  });
  const commands = (): Item[] => [
    ...(running && state !== null ? [command("New chat…", "add", () => newChat())] : []),
    ...VIEW_IDS.map((id) =>
      command(`Go to ${VIEWS[id].title}`, VIEWS[id].icon, () =>
        update((current) => showView(current, id)),
      ),
    ),
    ...tabs.map((id) => command(`Show ${tabTitle(id, file)}`, "command", () => reveal(id))),
    ...SECTION_TITLES.map((title) =>
      command(`Settings: ${title}`, "settings", () => setSettings(title)),
    ),
    ...(beside === null
      ? []
      : [command(`Close ${targetTitle(beside)}`, "close", () => setBeside(null))]),
  ];

  return (
    <DraftsContext.Provider value={drafts}>
      <RevealContext.Provider value={reveal}>
        <OpenChatContext.Provider value={chat}>
          <div className="app">
            <TopBar
              folder={folder}
              head={head}
              state={state}
              onSearch={() => setPalette(true)}
            />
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
                    onClick={() => setSettings(SECTION_TITLES[0])}
                  />
                </nav>
                {layout.view === "chats" && (
                  <ChangesContext.Provider value={changes}>
                    <Chats
                      folder={folder.name}
                      layout={layout}
                      tabs={tabs}
                      file={file}
                      agents={agents}
                      onCloseFile={() => setFile(null)}
                      onManageWorkflows={() => update((current) => showView(current, "workflows"))}
                      onTab={reveal}
                      onAdd={(tab) => update((current) => addTab(current, tab))}
                      onResize={(px) => update((current) => resize(current, px))}
                    />
                  </ChangesContext.Provider>
                )}
                <Tools
                  layout={layout}
                  state={state}
                  opened={opened}
                  actions={{ startChat: newChat, openSettings: setSettings }}
                />
                {beside !== null && (
                  <Beside
                    key={`${beside.kind}:${beside.kind === "chat" ? beside.id : targetTitle(beside)}`}
                    target={beside}
                    onClose={() => setBeside(null)}
                  />
                )}
              </div>
            )}
            {statusBar}
            {settings !== null && (
              <SettingsDialog
                section={settings}
                actions={{
                  openWorkflows: () => {
                    setSettings(null);
                    update((current) => showView(current, "workflows"));
                  },
                }}
                onClose={() => setSettings(null)}
              />
            )}
            {palette && layout !== null && (
              <Palette
                project={state?.projects[0]?.name ?? null}
                commands={commands()}
                onClose={() => setPalette(false)}
                onOpen={({ action }, aside) => {
                  // Closed first, so that a dialog it opens gives the focus back to what had it.
                  flushSync(() => setPalette(false));
                  if (action.kind === "command") action.run();
                  else if (aside) setBeside(action);
                  else openTarget(action);
                }}
              />
            )}
          </div>
        </OpenChatContext.Provider>
      </RevealContext.Provider>
    </DraftsContext.Provider>
  );
}

/** ⌘N opens New chat, whether the page hears it or the menu does. Not over a dialog. */
function useNewChatKey(open: () => void) {
  useEffect(() => {
    const fromKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isNewChatKey(event)) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      event.preventDefault();
      open();
    };
    window.addEventListener("keydown", fromKey);
    const stopMenu = window.openfleet.folder.onNewChat(open);
    return () => {
      window.removeEventListener("keydown", fromKey);
      stopMenu();
    };
  });
}

/** ⌘, opens Settings, whether the page hears it or the menu does. Not over another dialog,
 *  which may hold something half written; over Settings, it stays as it is. */
function useSettingsKey(open: () => void) {
  useEffect(() => {
    const openUnlessCovered = () => {
      if (document.querySelector('[aria-modal="true"]') === null) open();
    };
    const fromKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isSettingsKey(event)) return;
      event.preventDefault();
      openUnlessCovered();
    };
    window.addEventListener("keydown", fromKey);
    const stopMenu = window.openfleet.folder.onSettings(openUnlessCovered);
    return () => {
      window.removeEventListener("keydown", fromKey);
      stopMenu();
    };
  });
}

/** Whether the palette is open: ⌘K opens and closes it, whether the page hears it or the menu
 *  does. Not over a dialog, which may hold something half written. */
function usePalette(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const toggle = () => {
      if (open) setOpen(false);
      else if (document.querySelector('[aria-modal="true"]') === null) setOpen(true);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPaletteKey(event)) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    const stopMenu = window.openfleet.folder.onPalette(toggle);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stopMenu();
    };
  }, [open]);
  return [open, setOpen];
}

const tabTitle = (id: TabId, file: string | null) =>
  id === "file" ? (file?.split("/").at(-1) ?? "File") : TABS[id].title;

/** The open chat's tabs that have something to show (ADR 0015): Chat, Changes and Terminal always,
 *  Team with more than one agent, Preview while it has a server or a page, Plan when its workflow
 *  plans or a plan of it waits or was answered, Pull request in a repository with a remote. */
export function tabsThatApply(
  chat: OpenChat | null,
  state: LiveState | null,
  head: GitHead | null,
  previews: readonly PreviewTab[],
  file: string | null,
  agents: number,
): TabId[] {
  const applies: Partial<Record<TabId, boolean>> = {
    team: agents > 1,
    preview: previewShown(chat, previews),
    plan: chat !== null && (chat.plans || chatPlan(chat, state?.decisions ?? []) !== null),
    pr: head?.remote === true,
    file: file !== null,
  };
  return TAB_IDS.filter((id) => applies[id] ?? true);
}

/** A folder without Git has no branches and no pull requests (ADR 0015). */
const withoutGit = (state: LiveState | null) =>
  state?.projects.some((project) => project.git === false) ?? false;

/** The Chats view: the chats and their agents in the sidebar, and the tabs. */
function Chats({
  folder,
  layout,
  tabs,
  file,
  agents,
  onCloseFile,
  onManageWorkflows,
  onTab,
  onAdd,
  onResize,
}: {
  /** The folder's name. */
  folder: string;
  layout: Layout;
  tabs: TabId[];
  /** The file in the File tab. */
  file: string | null;
  /** How many the open chat has. */
  agents: number;
  onCloseFile(): void;
  onManageWorkflows(): void;
  onTab(tab: TabId): void;
  /** Adds a tab that doesn't show, by hand. */
  onAdd(tab: TabId): void;
  onResize(px: number): void;
}) {
  // The saved tab stays saved while it doesn't apply: it comes back with what it shows.
  const active = tabs.includes(layout.tab) ? layout.tab : tabs[0];
  const hidden = (Object.keys(TABS) as (keyof typeof TABS)[]).filter((id) => !tabs.includes(id));
  const newChat = useNewChat() !== null;
  const changed = totals(useContext(ChangesContext)?.changes ?? null);

  return (
    <>
      <section className="sidebar" aria-label="Chats" style={{ width: layout.sidebar }}>
        <ChatList />
        <Agents />
      </section>
      <Splitter width={layout.sidebar} onResize={onResize} />
      {newChat ? (
        <main className="main" aria-label="New chat">
          <NewChat folder={folder} onManageWorkflows={onManageWorkflows} />
        </main>
      ) : (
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
                {tabTitle(id, file)}
                {id === "team" && <span className="count"> {agents}</span>}
                {id === "changes" && changed !== null && (
                  <>
                    {" "}
                    <Counts {...changed} />
                  </>
                )}
              </Tab>
            ))}
            {file !== null && (
              <IconButton
                icon="close"
                label={`Close ${tabTitle("file", file)}`}
                onClick={onCloseFile}
              />
            )}
            {hidden.length > 0 && (
              <Menu
                label="Add a tab"
                icon="add"
                items={hidden.map((id) => [TABS[id].title, () => onAdd(id)])}
              />
            )}
          </Tabs>
          <div
            className="tabpanel"
            role="tabpanel"
            id="chat-panel"
            aria-label={tabTitle(active, file)}
          >
            {active !== "file" ? TABS[active].body : file !== null && <FileView path={file} />}
          </div>
        </main>
      )}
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
function Tools({
  layout,
  state,
  opened,
  actions,
}: {
  layout: Layout;
  state: LiveState | null;
  opened: Opened;
  actions: ViewActions;
}) {
  const [kept, setKept] = useState<readonly ToolId[]>([]);
  const view = layout.view === "chats" ? null : layout.view;
  if (view !== null && KEPT.includes(view) && !kept.includes(view)) {
    setKept([...kept, view]);
  }
  const ids = Object.keys(TOOLS) as ToolId[];

  return ids
    .filter((id) => id === view || kept.includes(id))
    .map((id) => (
      <main key={id} className="main" aria-labelledby={`view-${id}`} hidden={id !== view}>
        <h2 id={`view-${id}`}>{VIEWS[id].title}</h2>
        <div className="view-body">
          {id === "source" && withoutGit(state) ? (
            <p className="placeholder">This folder has no Git, so it has no branches to show.</p>
          ) : (
            TOOLS[id](opened, actions)
          )}
        </div>
      </main>
    ));
}
