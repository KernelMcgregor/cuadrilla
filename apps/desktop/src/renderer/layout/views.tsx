// What the window's fixed parts show: each view of the left bar, and each tab of the Chats view.
// These are the panels as they were built before M8, in their new places; the later M8 issues
// replace them one by one.

import type { ReactNode } from "react";

import type { IconName } from "../design/Icon";
import { GraphPanel } from "../graph/GraphPanel";
import { IssuesPanel } from "../issues/IssuesPanel";
import { LedgerPanel } from "../ledger/LedgerPanel";
import { MemoryPanel } from "../memory/MemoryPanel";
import { PlanPanel } from "../plan/PlanPanel";
import { PullPanel } from "../pr/PullPanel";
import { PreviewPanel } from "../preview/PreviewPanel";
import { SessionPanel } from "../session/SessionPanel";
import { TerminalPanel } from "../terminal/TerminalPanel";
import { WorkflowsPanel } from "../workflows/WorkflowsPanel";
import type { TabId, ViewId } from "./model";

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

export const TOOLS: Record<ToolId, ReactNode> = {
  source: <GraphPanel />,
  issues: <IssuesPanel />,
  memory: <MemoryPanel />,
  workflows: <WorkflowsPanel />,
  usage: <LedgerPanel />,
};

export const TABS: Record<TabId, { title: string; body: ReactNode }> = {
  session: { title: "Session", body: <SessionPanel /> },
  terminal: { title: "Terminal", body: <TerminalPanel /> },
  preview: { title: "Preview", body: <PreviewPanel /> },
  plan: { title: "Plan review", body: <PlanPanel /> },
  pr: { title: "Pull request", body: <PullPanel /> },
};
