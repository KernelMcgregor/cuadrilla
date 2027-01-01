// A folder's window, in fixed parts (ADR 0013, ADR 0015): the top bar, the left bar with its
// views, and the status bar. Chats has a sidebar and tabs; every other view fills the main area.
// What is open, and the sidebar's width, are saved per folder. The command palette (⌘K) opens
// things in their view or tab, or in one pane beside the main area; what it opened is not saved.
// The Chats view's tabs are the open chat's: the Shell works it out and gives it to them.

import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import type { Folder } from "../../main/folders";
import type { GitHead } from "../../main/git";
import type { PreviewTab } from "../../main/previews";
import { ChangesContext, totals, useReadChanges } from "../changes/changes";
import { ChatHeader } from "../chats/ChatHeader";
import { ChatList } from "../chats/ChatList";
import { ChatStrip } from "../chats/ChatStrip";
import { NewChat } from "../chats/NewChat";
import {
  closeNewChat,
  openNewChat,
  openNewChatAbout,
  openWorkflowPick,
  useNewChat,
  type NewChatShown,
} from "../chats/newChatStore";
import {
  OpenChatContext,
  useChatRows,
  useOpenChat,
  useSelectedChat,
  type OpenChat,
} from "../chats/open";
import { IconButton } from "../design/Button";
import { Count, Counts } from "../design/Counts";
import { Menu } from "../design/Menu";
import { Tab, Tabs } from "../design/Tabs";
import { askConflicts } from "../conflicts/asked";
import { askCommit } from "../graph/asked";
import { Beside, targetTitle } from "../palette/Beside";
import { FileView } from "../palette/FileView";
import { isNewChatKey, isSettingsKey, isTerminalKey, shortcut, TERMINAL_KEYS } from "../palette/keys";
import { Palette } from "../palette/Palette";
import type { Item, Target } from "../palette/search";
import { usePalette } from "../palette/usePalette";
import { chatPlan } from "../plan/selection";
import { previewShown } from "../preview/shown";
import { usePreviewTabs } from "../preview/usePreviewTabs";
import { selectAgent, useSelectedAgent } from "../session/selection";
import type { Place } from "../source/runs";
import {
  FIRST_SECTION,
  SETTINGS_FOUND,
  SettingsDialog,
  type SectionTitle,
} from "../settings/SettingsDialog";
import { isRefused, NoGitBanner, withoutGit } from "../source/NoGit";
import { SourceRefused, SourceWithoutGit } from "../source/SourcePanel";
import type { LiveState } from "../tasks/state";
import { useLiveState } from "../tasks/useLiveState";
import { chatsWaiting, useTeam } from "../team/team";
import { Guide } from "../guide/Guide";
import { guideShows } from "../guide/steps";
import { ConflictsContext, leftIn, useConflicts, useReadConflicts } from "../conflicts/conflicts";
import { DraftsContext } from "./drafts";
import {
  addTab,
  DEFAULT_LAYOUT,
  guideAt,
  resize,
  showIssues,
  showTab,
  showView,
  TAB_IDS,
  VIEW_IDS,
  type Guided,
  type Layout,
  type TabId,
} from "./model";
import {
  OpenCommitContext,
  OpenSettingsContext,
  ShowConflictsContext,
  OpenWorkflowContext,
  RevealContext,
  TryContext,
} from "./reveal";
import { Splitter } from "./Splitter";
import { TopBar } from "./TopBar";
import { useHead } from "./useHead";
import { useSavedLayout } from "./useSavedLayout";
import { useNarrow, useOver } from "./width";
import { TABS, TOOLS, VIEWS, type Opened, type ToolId, type ViewActions } from "./views";

/** Views that stay as they were left, filters and unsaved edits included, once opened. */
const KEPT: readonly ToolId[] = ["issues", "memory", "workflows", "usage"];

export function Shell({ folder, statusBar }: { folder: Folder; statusBar: ReactNode }) {
  const [layout, update] = useSavedLayout(folder.path);
  // A folder opens on New chat, before anything shows.
  useLayoutEffect(() => openNewChat(), []);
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
  const conflicts = useReadConflicts(chat, state);
  const applies = tabsThatApply(chat, state, head, previews, file, agents, conflicts.unfinished.length > 0);
  const tabs = TAB_IDS.filter(
    (id) => applies.includes(id) || (!PASSING.includes(id) && layout?.added.includes(id)),
  );
  const tryIt = (chatId?: string) => {
    if (chatId !== undefined) selectAgent(chatId);
    // The tabs are still those of the chat shown until now: another chat's may have no Preview.
    const shown = chatId === undefined || chatId === chat?.id;
    if (shown && applies.includes("preview")) return reveal("preview");
    closeNewChat();
    update((current) => addTab(current, "preview"));
  };
  const mapped = (state?.projects[0]?.map ?? null) !== null;
  const waiting = state === null ? 0 : chatsWaiting(state).size;
  const newChat = (branch: string | null = null, repo: string | null = null) => {
    openNewChat(null, null, branch, repo);
    update((current) => showView(current, "chats"));
  };
  useNewChatKey(() => newChat());
  useSettingsKey(() => setSettings((open) => open ?? FIRST_SECTION));
  // Back from the Terminal, to the tab, the view or New chat, whichever it was opened over.
  const before = useRef<{ layout: Layout; newChat: NewChatShown | null } | null>(null);
  const choosing = useNewChat();
  useTerminalKey(() => {
    if (layout === null) return;
    if (layout.view !== "chats" || layout.tab !== "terminal" || choosing !== null) {
      before.current = { layout, newChat: choosing };
      return reveal("terminal");
    }
    const { view, tab } = before.current?.layout ?? DEFAULT_LAYOUT;
    const back = before.current?.newChat ?? null;
    before.current = null;
    if (back !== null) openNewChat(back.issue, back.workflow, back.branch);
    update((current) => ({ ...current, view, tab: tab === "terminal" ? "chat" : tab }));
  });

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

  const openWorkflow = (name: string) => {
    const project = state?.projects[0]?.name;
    if (project !== undefined) openTarget({ kind: "workflow", project, name });
  };

  const openCommit = (hash: string, repo?: string) => {
    askCommit({ hash, repo });
    update((current) => showView(current, "source"));
  };

  const showConflicts = (place: Place) => {
    if (place.chat !== undefined) {
      selectAgent(place.chat);
      return reveal("conflicts");
    }
    askConflicts(place);
    update((current) => showView(current, "source"));
  };

  // One no graph took, as of a repository that is gone, must not open on a later visit.
  const inSource = layout?.view === "source";
  useEffect(() => {
    if (inSource) return;
    askCommit(null);
    askConflicts(null);
  }, [inSource]);

  const command = (title: string, icon: Item["icon"], run: () => void, keys?: string): Item => ({
    key: `command:${title}`,
    group: "Commands",
    icon,
    title,
    keys,
    action: { kind: "command", run },
  });
  const commands = (): Item[] => [
    ...(running && state !== null
      ? [
          command("New chat…", "add", () => newChat(), shortcut("N")),
          command("Start a chat with workflow…", "workflows", () => {
            openWorkflowPick();
            update((current) => showView(current, "chats"));
          }),
        ]
      : []),
    ...VIEW_IDS.map((id) =>
      command(`Go to ${VIEWS[id].title}`, VIEWS[id].icon, () =>
        update((current) => showView(current, id)),
      ),
    ),
    ...tabs.map((id) =>
      command(
        `Show ${tabTitle(id, file)}`,
        "command",
        () => reveal(id),
        id === "terminal" ? TERMINAL_KEYS() : undefined,
      ),
    ),
    ...SETTINGS_FOUND.map(([name, section]) =>
      command(
        // Git keeps its capital: it is a name.
        `Settings: ${name.startsWith("Git") ? name : name.charAt(0).toLowerCase() + name.slice(1)}`,
        "settings",
        () => setSettings(section),
        section === FIRST_SECTION ? shortcut(",") : undefined,
      ),
    ),
    ...(beside === null
      ? []
      : [command(`Close ${targetTitle(beside)}`, "close", () => setBeside(null))]),
  ];

  return (
    <DraftsContext.Provider value={drafts}>
      <RevealContext.Provider value={reveal}>
        <OpenWorkflowContext.Provider value={openWorkflow}>
        <TryContext.Provider value={tryIt}>
        <OpenCommitContext.Provider value={openCommit}>
        <ShowConflictsContext.Provider value={showConflicts}>
        <OpenSettingsContext.Provider value={setSettings}>
        <OpenChatContext.Provider value={chat}>
        <ConflictsContext.Provider value={conflicts}>
          <div className="app">
            <TopBar
              folder={folder}
              head={head}
              state={state}
              starts={starts}
              onSearch={() => setPalette(true)}
              onAutomation={() => setSettings("Automation")}
            />
            {layout === null ? (
              <p className="placeholder loading">Loading the layout…</p>
            ) : (
              <div className="shell" data-testid="shell">
                <nav className="leftbar" aria-label="Views">
                  {/* Map is there once the project has one; the palette always goes to it. */}
                  {VIEW_IDS.filter((id) => id !== "map" || layout.view === "map" || mapped).map((id) => (
                    <IconButton
                      key={id}
                      icon={VIEWS[id].icon}
                      label={VIEWS[id].title}
                      count={id === "chats" ? waiting : 0}
                      counted={waiting === 1 ? "chat waits on you" : "chats wait on you"}
                      aria-current={id === layout.view ? "page" : undefined}
                      onClick={() => update((current) => showView(current, id))}
                    />
                  ))}
                  <IconButton
                    className="leftbar-end"
                    icon="settings"
                    label="Settings"
                    onClick={() => setSettings(FIRST_SECTION)}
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
                      state={state}
                      running={running}
                      noGit={withoutGit(state) !== null}
                      onCloseFile={() => setFile(null)}
                      onManageWorkflows={() => update((current) => showView(current, "workflows"))}
                      onTab={reveal}
                      onAdd={(tab) => update((current) => addTab(current, tab))}
                      onGuide={(guide) => update((current) => guideAt(current, guide))}
                      onResize={(px) => update((current) => resize(current, px))}
                    />
                  </ChangesContext.Provider>
                )}
                <Tools
                  layout={layout}
                  state={state}
                  opened={opened}
                  actions={{
                    startChatOn: newChat,
                    startChat: () => newChat(),
                    askAbout: (text) => {
                      openNewChatAbout(text);
                      update((current) => showView(current, "chats"));
                    },
                    open: openTarget,
                    issuesLayout: layout.issues,
                    showIssues: (issues) => update((current) => showIssues(current, issues)),
                    openSettings: setSettings,
                  }}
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
                  openSkills: () => {
                    setSettings(null);
                    setOpened((now) => ({ ...now, page: { page: "skills" } }));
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
                agents={state?.projects[0]?.agents}
                open={chat === null ? null : { id: chat.id, changes: changes.changes }}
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
        </ConflictsContext.Provider>
        </OpenChatContext.Provider>
        </OpenSettingsContext.Provider>
        </ShowConflictsContext.Provider>
        </OpenCommitContext.Provider>
        </TryContext.Provider>
        </OpenWorkflowContext.Provider>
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

/** ⌃` shows the Terminal tab, or goes back from it. Heard before the terminal in front, which
 *  would send it to its shell. Not over a dialog. */
function useTerminalKey(toggle: () => void) {
  // In step with what shows: a key pressed as the layout arrives finds it.
  useLayoutEffect(() => {
    const fromKey = (event: KeyboardEvent) => {
      if (!isTerminalKey(event)) return;
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggle();
    };
    window.addEventListener("keydown", fromKey, true);
    return () => window.removeEventListener("keydown", fromKey, true);
  });
}

const tabTitle = (id: TabId, file: string | null) =>
  id === "file" ? (file?.split("/").at(-1) ?? "File") : TABS[id].title;

/** Tabs that are there only while they have something: `+` doesn't add them. */
const PASSING: readonly TabId[] = ["conflicts", "diagram", "file"];

/** The open chat's tabs that have something to show (ADR 0015): Chat, Changes and Terminal always,
 *  Team with more than one agent, Preview while it has a server or a page, Plan when its workflow
 *  plans or a plan of it waits or was answered, Diagram once its lead drew one, Pull request in a repository with a remote: in a
 *  folder that only holds some, once the chat changed one; Conflicts while a merge is unfinished. */
export function tabsThatApply(
  chat: OpenChat | null,
  state: LiveState | null,
  head: GitHead | null,
  previews: readonly PreviewTab[],
  file: string | null,
  agents: number,
  conflicts = false,
): TabId[] {
  const applies: Partial<Record<TabId, boolean>> = {
    team: agents > 1,
    conflicts,
    preview: previewShown(chat, previews),
    plan: chat !== null && (chat.plans || chatPlan(chat, state?.decisions ?? []) !== null),
    diagram: chat !== null && chat.diagrams !== null,
    pr:
      head?.remote === true &&
      (state?.projects[0]?.git !== false || (chat?.repos.some((repo) => repo.changed) ?? false)),
    file: file !== null,
  };
  return TAB_IDS.filter((id) => applies[id] ?? true);
}

/** The Chats view: the chats in the sidebar, and the tabs. */
function Chats({
  folder,
  layout,
  tabs,
  file,
  agents,
  state,
  running,
  noGit,
  onCloseFile,
  onManageWorkflows,
  onTab,
  onAdd,
  onGuide,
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
  state: LiveState | null;
  /** The service is. */
  running: boolean;
  /** The folder has no Git. */
  noGit: boolean;
  onCloseFile(): void;
  onManageWorkflows(): void;
  onTab(tab: TabId): void;
  /** Adds a tab that doesn't show, by hand. */
  onAdd(tab: TabId): void;
  onGuide(guided: Guided): void;
  onResize(px: number): void;
}) {
  // The saved tab stays saved while it doesn't apply: it comes back with what it shows.
  const active = tabs.includes(layout.tab) ? layout.tab : tabs[0];
  const hidden = (Object.keys(TABS) as (keyof typeof TABS)[]).filter((id) => !tabs.includes(id) && !PASSING.includes(id));
  const newChat = useNewChat() !== null;
  // An archived chat has left the live state: its row is found by the agent picked.
  const picked = useSelectedAgent();
  const chat = useOpenChat();
  const chatId = chat?.id ?? picked;
  const rows = useChatRows();
  const row = rows.find((each) => each.id === chatId);
  const project = state?.projects[0]?.name;
  const changes = useContext(ChangesContext)?.changes ?? null;
  const changed = totals(changes);
  const inRepos = changes?.repos.length ?? 0;
  const left = leftIn(useConflicts().unfinished);

  // On a small window the list is folded to a strip, and opens over the content until you pick.
  const narrow = useNarrow();
  const [listed, setListed] = useState(false);
  const list = useRef<HTMLElement>(null);
  const over = narrow && listed;
  // It does not open by itself when the window gets small again.
  if (listed && !narrow) setListed(false);
  useOver("chats", list, over, () => setListed(false));
  useEffect(() => {
    if (over) list.current?.focus();
  }, [over]);

  return (
    <>
      {narrow && (
        <ChatStrip
          chats={rows}
          openId={newChat ? null : (chatId ?? null)}
          listed={over}
          disabled={!running || project === undefined}
          onNew={() => {
            openNewChat();
            setListed(false);
          }}
          onOpen={(each) => {
            selectAgent(each.id);
            onTab("chat");
            setListed(false);
          }}
          onList={() => setListed(!over)}
        />
      )}
      {/* Folded, it still reads the chats: the strip and the tabs show what it read. */}
      <section
        className="sidebar"
        aria-label="Chats"
        ref={list}
        tabIndex={over ? -1 : undefined}
        hidden={narrow && !over}
        data-over={over || undefined}
        style={{ width: layout.sidebar }}
      >
        <ChatList onPick={() => setListed(false)} />
      </section>
      {!narrow && <Splitter width={layout.sidebar} onResize={onResize} />}
      {newChat ? (
        <main className="main" aria-label="New chat">
          <NewChat folder={folder} onManageWorkflows={onManageWorkflows} />
        </main>
      ) : (
        <main className="main">
          {row !== undefined && project !== undefined && (
            <ChatHeader key={row.id} chat={row} project={project} state={state} />
          )}
          <Tabs label="Chat tabs" className="chat-tabs">
            {tabs.map((id) => (
              <Tab
                key={id}
                id={`tab-${id}`}
                selected={id === active}
                aria-controls="chat-panel"
                title={id === "file" ? (file ?? undefined) : TABS[id].title}
                onClick={() => onTab(id)}
              >
                {tabTitle(id, file)}
                {id === "team" && <span className="count"> <Count value={agents} /></span>}
                {id === "conflicts" && left > 0 && <span className="count left"> <Count value={left} /> left</span>}
                {id === "changes" && changed !== null && (
                  <>
                    {" "}
                    {inRepos > 1 && <span className="count"><Count value={inRepos} /> repos · </span>}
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
          {noGit && active === "chat" && chat !== null && <NoGitBanner key={chat.id} chat={chat} />}
          <div
            className="tabpanel"
            role="tabpanel"
            id="chat-panel"
            aria-label={tabTitle(active, file)}
          >
            {active !== "file" ? TABS[active].body : file !== null && <FileView path={file} />}
          </div>
          {row !== undefined && active === "chat" && guideShows(layout.guide, rows.length) && (
            <Guide
              at={layout.guide}
              about={{ team: tabs.includes("team"), noGit }}
              onStep={onGuide}
            />
          )}
        </main>
      )}
    </>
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
  const noGit = withoutGit(state);

  return ids
    .filter((id) => id === view || kept.includes(id))
    .map((id) => (
      <main key={id} className="main" aria-labelledby={`view-${id}`} hidden={id !== view}>
        <div className="view-body">
          {id === "source" && isRefused(state) ? (
            <SourceRefused />
          ) : id === "source" && noGit !== null ? (
            <SourceWithoutGit project={noGit.name} />
          ) : (
            TOOLS[id](opened, actions)
          )}
        </div>
      </main>
    ));
}
