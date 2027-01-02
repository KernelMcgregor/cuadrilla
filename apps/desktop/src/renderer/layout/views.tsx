// What the window's fixed parts show: each view of the left bar, and each tab of the Chats view.
// These are the panels as they were built before M8, in their new places; the later M8 issues
// replace them one by one.

import type { ReactNode } from "react";

import type { IconName } from "../design/Icon";
import { ChangesPanel } from "../changes/ChangesPanel";
import { ChatPanel } from "../chat/ChatPanel";
import { ConflictsPanel } from "../conflicts/ConflictsPanel";
import { DiagramPanel } from "../diagram/DiagramPanel";
import { MapView } from "../diagram/MapView";
import { IssuesPanel } from "../issues/IssuesPanel";
import { MemoryView } from "../memory/MemoryView";
import { PlanPanel } from "../plan/PlanPanel";
import { PullPanel } from "../pr/PullPanel";
import { PreviewPanel } from "../preview/PreviewPanel";
import { SourcePanel } from "../source/SourcePanel";
import { TeamPanel } from "../team/TeamPanel";
import { TerminalPanel } from "../terminal/TerminalPanel";
import { UsageView } from "../usage/UsageView";
import type { Page } from "../workflows/Side";
import { WorkflowsPanel } from "../workflows/WorkflowsPanel";
import type { Target } from "../palette/search";
import type { SectionTitle } from "../settings/SettingsDialog";
import type { IssuesLayout, TabId, ViewId } from "./model";

/** The views but Chats, which has the sidebar and the tabs instead of a body. Each draws its own
 *  heading, `view-<id>`, in its own sidebar. */
export type ToolId = Exclude<ViewId, "chats">;

export const VIEWS: Record<ViewId, { title: string; icon: IconName }> = {
  chats: { title: "Chats", icon: "chats" },
  source: { title: "Source control", icon: "source" },
  issues: { title: "Issues", icon: "issues" },
  memory: { title: "Memory", icon: "memory" },
  workflows: { title: "Workflows", icon: "workflows" },
  map: { title: "Map", icon: "map" },
  usage: { title: "Usage", icon: "usage" },
};

/** The workflow and the memory the palette opened last, for the view that shows each, and the
 *  page of Workflows that Settings did. */
export interface Opened {
  workflow?: Extract<Target, { kind: "workflow" }>;
  memory?: Extract<Target, { kind: "memory" }>;
  page?: { page: Page };
}

/** What a view may ask of the window. */
export interface ViewActions {
  /** Opens New chat in the Chats view, starting from the branch, of `repo` in a folder of
   *  several repositories. */
  startChatOn(branch: string, repo?: string): void;
  /** Opens New chat in the Chats view. */
  startChat(): void;
  /** The same, its message begun with `text`. */
  askAbout(text: string): void;
  /** Opens a chat or a file, as the search does. */
  open(target: Target): void;
  /** The Issues view as a list or a board, and the way to change it: the layout keeps it. */
  issuesLayout: IssuesLayout;
  showIssues(layout: IssuesLayout): void;
  /** Opens Settings at a section. */
  openSettings(section: SectionTitle): void;
}

export const TOOLS: Record<ToolId, (opened: Opened, actions: ViewActions) => ReactNode> = {
  source: (_opened, { startChatOn }) => <SourcePanel onStartChat={startChatOn} />,
  issues: (_opened, { issuesLayout, showIssues }) => (
    <IssuesPanel layout={issuesLayout} onLayout={showIssues} />
  ),
  memory: ({ memory }) => <MemoryView show={memory} />,
  workflows: ({ workflow, page }) => <WorkflowsPanel show={workflow} go={page} />,
  map: (_opened, { askAbout, open, openSettings }) => (
    <MapView onAsk={askAbout} onOpen={open} onOpenSettings={() => openSettings("Capabilities")} />
  ),
  usage: (_opened, { openSettings, startChat }) => (
    <UsageView onOpenSettings={openSettings} onStartChat={startChat} />
  ),
};

export const TABS: Record<Exclude<TabId, "file">, { title: string; body: ReactNode }> = {
  chat: { title: "Chat", body: <ChatPanel /> },
  team: { title: "Team", body: <TeamPanel /> },
  changes: { title: "Changes", body: <ChangesPanel /> },
  conflicts: { title: "Conflicts", body: <ConflictsPanel /> },
  terminal: { title: "Terminal", body: <TerminalPanel /> },
  preview: { title: "Preview", body: <PreviewPanel /> },
  plan: { title: "Plan", body: <PlanPanel /> },
  diagram: { title: "Diagram", body: <DiagramPanel /> },
  pr: { title: "Pull request", body: <PullPanel /> },
};
