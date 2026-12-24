// What the window's fixed parts show: each view of the left bar, and each tab of the Chats view.
// These are the panels as they were built before M8, in their new places; the later M8 issues
// replace them one by one.

import type { ReactNode } from "react";

import type { ListedIssue } from "../../main/trackers";
import type { IconName } from "../design/Icon";
import { ChangesPanel } from "../changes/ChangesPanel";
import { ChatPanel } from "../chat/ChatPanel";
import { IssuesPanel } from "../issues/IssuesPanel";
import { MemoryView } from "../memory/MemoryView";
import { PlanPanel } from "../plan/PlanPanel";
import { PullPanel } from "../pr/PullPanel";
import { PreviewPanel } from "../preview/PreviewPanel";
import { SourcePanel } from "../source/SourcePanel";
import { TeamPanel } from "../team/TeamPanel";
import { TerminalPanel } from "../terminal/TerminalPanel";
import { UsageView } from "../usage/UsageView";
import { WorkflowsPanel } from "../workflows/WorkflowsPanel";
import type { Target } from "../palette/search";
import type { SectionTitle } from "../settings/SettingsDialog";
import type { IssuesLayout, TabId, ViewId } from "./model";

/** The views but Chats, which has the sidebar and the tabs instead of a body. */
export type ToolId = Exclude<ViewId, "chats">;

export const VIEWS: Record<ViewId, { title: string; icon: IconName }> = {
  chats: { title: "Chats", icon: "chats" },
  source: { title: "Source control", icon: "source" },
  issues: { title: "Issues", icon: "issues" },
  memory: { title: "Memory", icon: "memory" },
  workflows: { title: "Workflows", icon: "workflows" },
  usage: { title: "Usage", icon: "usage" },
};

/** The workflow and the memory the palette opened last, for the view that shows each. */
export interface Opened {
  workflow?: Extract<Target, { kind: "workflow" }>;
  memory?: Extract<Target, { kind: "memory" }>;
}

/** The views that draw their own heading, with the id `view-<id>`: no bar over them. */
export const HEADED: readonly ToolId[] = ["source", "issues"];

/** What a view may ask of the window. */
export interface ViewActions {
  /** Opens New chat in the Chats view, from the issue. */
  startChat(issue: ListedIssue, workflow: string | null): void;
  /** Opens New chat in the Chats view, starting from the branch. */
  startChatOn(branch: string): void;
  /** The Issues view as a list or a board, and the way to change it: the layout keeps it. */
  issuesLayout: IssuesLayout;
  showIssues(layout: IssuesLayout): void;
  /** Opens Settings at a section. */
  openSettings(section: SectionTitle): void;
}

export const TOOLS: Record<ToolId, (opened: Opened, actions: ViewActions) => ReactNode> = {
  source: (_opened, { startChatOn }) => <SourcePanel onStartChat={startChatOn} />,
  issues: (_opened, { startChat, issuesLayout, showIssues }) => (
    <IssuesPanel layout={issuesLayout} onLayout={showIssues} onStartChat={startChat} />
  ),
  memory: ({ memory }) => <MemoryView show={memory} />,
  workflows: ({ workflow }) => <WorkflowsPanel show={workflow} />,
  usage: (_opened, { openSettings }) => <UsageView onOpenSettings={openSettings} />,
};

export const TABS: Record<Exclude<TabId, "file">, { title: string; body: ReactNode }> = {
  chat: { title: "Chat", body: <ChatPanel /> },
  team: { title: "Team", body: <TeamPanel /> },
  changes: { title: "Changes", body: <ChangesPanel /> },
  terminal: { title: "Terminal", body: <TerminalPanel /> },
  preview: { title: "Preview", body: <PreviewPanel /> },
  plan: { title: "Plan", body: <PlanPanel /> },
  pr: { title: "Pull request", body: <PullPanel /> },
};
