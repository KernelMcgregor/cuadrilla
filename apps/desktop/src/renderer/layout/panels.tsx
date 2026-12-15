// The panels the layout arranges. Each is a placeholder until its screen is built; the later
// screens replace `body` here.

import type { ReactNode } from "react";

import type { PanelId } from "./model";

export interface PanelSpec {
  title: string;
  body: ReactNode;
}

function Placeholder({ children }: { children: ReactNode }) {
  return <p className="placeholder">{children}</p>;
}

export const PANELS: Record<PanelId, PanelSpec> = {
  tasks: { title: "Tasks", body: <Placeholder>Tasks and their agents will show here.</Placeholder> },
  issues: { title: "Issues", body: <Placeholder>The repo's issues will show here.</Placeholder> },
  session: {
    title: "Session",
    body: <Placeholder>The selected agent's session will show here.</Placeholder>,
  },
  terminal: {
    title: "Terminal",
    body: <Placeholder>A terminal in the agent's worktree will open here.</Placeholder>,
  },
  preview: {
    title: "Preview",
    body: <Placeholder>The browser preview will show here.</Placeholder>,
  },
  graph: { title: "Graph", body: <Placeholder>The branch graph will show here.</Placeholder> },
  pr: { title: "Pull request", body: <Placeholder>The task's pull request will show here.</Placeholder> },
  bus: {
    title: "Message bus",
    body: <Placeholder>Messages between agents will show here.</Placeholder>,
  },
  ledger: {
    title: "Token ledger",
    body: <Placeholder>Token use per agent and task will show here.</Placeholder>,
  },
  questions: {
    title: "Questions",
    body: <Placeholder>Questions the agents ask you will show here.</Placeholder>,
  },
  memory: { title: "Memory", body: <Placeholder>Memory cards will show here.</Placeholder> },
};
