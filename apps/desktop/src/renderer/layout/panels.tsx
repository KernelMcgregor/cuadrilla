// The panels the layout arranges. Each is a placeholder until its screen is built; the later
// screens replace `body` here.

import type { ReactNode } from "react";

import { LedgerPanel } from "../ledger/LedgerPanel";
import { MemoryPanel } from "../memory/MemoryPanel";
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
  issues: { title: "Issues", body: <Placeholder>The repo's issues will show here.</Placeholder> },
  session: {
    title: "Session",
    body: <Placeholder>The selected agent's session will show here.</Placeholder>,
  },
  terminal: { title: "Terminal", body: <TerminalPanel /> },
  preview: {
    title: "Preview",
    body: <Placeholder>The browser preview will show here.</Placeholder>,
  },
  graph: { title: "Graph", body: <Placeholder>The branch graph will show here.</Placeholder> },
  pr: { title: "Pull request", body: <Placeholder>The task's pull request will show here.</Placeholder> },
  skills: { title: "Skills", body: <SkillsPanel /> },
  workflows: { title: "Workflows", body: <WorkflowsPanel /> },
  bus: {
    title: "Message bus",
    body: <Placeholder>Messages between agents will show here.</Placeholder>,
  },
  ledger: { title: "Token ledger", body: <LedgerPanel /> },
  questions: {
    title: "Questions",
    body: <Placeholder>Questions the agents ask you will show here.</Placeholder>,
  },
  memory: { title: "Memory", body: <MemoryPanel /> },
};
