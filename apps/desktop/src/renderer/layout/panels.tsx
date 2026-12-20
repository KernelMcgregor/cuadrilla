// The panels the layout arranges. Each is a placeholder until its screen is built; the later
// screens replace `body` here.

import type { ReactNode } from "react";

import { GraphPanel } from "../graph/GraphPanel";
import { InboxPanel } from "../inbox/InboxPanel";
import { IssuesPanel } from "../issues/IssuesPanel";
import { LedgerPanel } from "../ledger/LedgerPanel";
import { MemoryPanel } from "../memory/MemoryPanel";
import { PlanPanel } from "../plan/PlanPanel";
import { PullPanel } from "../pr/PullPanel";
import { PreviewPanel } from "../preview/PreviewPanel";
import { SessionPanel } from "../session/SessionPanel";
import { SkillsPanel } from "../skills/SkillsPanel";
import { TasksPanel } from "../tasks/TasksPanel";
import { TerminalPanel } from "../terminal/TerminalPanel";
import { WorkflowsPanel } from "../workflows/WorkflowsPanel";
import type { PanelId } from "./model";

export interface PanelSpec {
  title: string;
  body: ReactNode;
}

function Placeholder({ children }: { children: ReactNode }) {
  return <p className="placeholder">{children}</p>;
}

export const PANELS: Record<PanelId, PanelSpec> = {
  tasks: { title: "Tasks", body: <TasksPanel /> },
  issues: { title: "Issues", body: <IssuesPanel /> },
  session: { title: "Session", body: <SessionPanel /> },
  plan: { title: "Plan review", body: <PlanPanel /> },
  terminal: { title: "Terminal", body: <TerminalPanel /> },
  preview: { title: "Preview", body: <PreviewPanel /> },
  graph: { title: "Graph", body: <GraphPanel /> },
  pr: { title: "Pull request", body: <PullPanel /> },
  skills: { title: "Skills", body: <SkillsPanel /> },
  workflows: { title: "Workflows", body: <WorkflowsPanel /> },
  bus: {
    title: "Message bus",
    body: <Placeholder>Messages between agents will show here.</Placeholder>,
  },
  ledger: { title: "Token ledger", body: <LedgerPanel /> },
  questions: { title: "Inbox", body: <InboxPanel /> },
  memory: { title: "Memory", body: <MemoryPanel /> },
};
