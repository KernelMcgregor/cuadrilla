import { describe, expect, it } from "vitest";

import {
  asSession,
  timeline,
  type BusMessage,
  type DecisionRecord,
  type SessionEvent,
} from "../src/renderer/session/session";

const event = (id: number, kind: string, text: string, ts = `2026-12-16T10:00:${pad(id)}+00:00`) =>
  ({ id, run_id: 1, ts, kind, text }) satisfies SessionEvent;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function message(id: number, fields: Partial<BusMessage> = {}): BusMessage {
  return {
    id,
    sender_id: "lead-1a2b",
    recipient_id: "w-3f2a",
    body: `note ${id}`,
    mode: "queued",
    created_at: "2026-12-16T10:00:00+00:00",
    delivered_at: null,
    withdrawn_at: null,
    ...fields,
  };
}

function decision(id: number, fields: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    id,
    agent_id: "w-3f2a",
    question: "Which port?",
    options: ["8790", "8791"],
    recommendation: null,
    state: "open",
    answer: null,
    created_at: "2026-12-16T10:00:00+00:00",
    kind: null,
    ...fields,
  };
}

describe("timeline", () => {
  it("turns prompts, replies, errors and notifications into messages", () => {
    const items = timeline(
      [
        event(1, "prompt", "build the login form"),
        event(2, "text", "On it."),
        event(3, "result", "Done."),
        event(4, "error", "the CLI failed"),
        event(5, "notification", "a child finished"),
      ],
      [],
      [],
    );
    expect(items.map((item) => (item.type === "turn" ? [item.role, item.text] : item.type))).toEqual([
      ["you", "build the login form"],
      ["agent", "On it."],
      ["agent", "Done."],
      ["error", "the CLI failed"],
      ["system", "a child finished"],
    ]);
  });

  it("folds consecutive tool calls and notes into one group", () => {
    const items = timeline(
      [
        event(1, "prompt", "go"),
        event(2, "tool", "Read src/app.ts"),
        event(3, "tool_result", "ok"),
        event(4, "info", "delivered 1 message(s) from lead-1a2b"),
        event(5, "text", "Read it."),
        event(6, "skill", "renderer-change"),
      ],
      [],
      [],
    );
    expect(items.map((item) => item.type)).toEqual(["turn", "steps", "turn", "steps"]);
    const steps = items[1];
    expect(steps.type === "steps" && steps.steps.map((step) => step.id)).toEqual([2, 3, 4]);
  });

  it("places bus messages and decisions by time, after events of the same second", () => {
    const at = (s: number) => `2026-12-16T10:00:${pad(s)}+00:00`;
    const items = timeline(
      [event(1, "prompt", "go", at(1)), event(2, "tool", "Bash ls", at(3)), event(3, "text", "Asked.", at(5))],
      [
        message(9, { sender_id: "w-3f2a", recipient_id: "lead-1a2b", created_at: at(3) }),
        message(8, { created_at: at(0) }),
      ],
      [decision(4, { created_at: at(4) })],
    );
    expect(items.map((item) => `${item.type}:${item.key}`)).toEqual([
      "bus:m8",
      "turn:e1",
      "steps:e2",
      "bus:m9",
      "decision:d4",
      "turn:e3",
    ]);
  });
});

describe("asSession", () => {
  it("reads the detail, events, messages and decisions", () => {
    const session = asSession({
      agent: { id: "w-3f2a", name: "tests", skills: ["renderer-change"], owned_paths: null },
      events: [event(1, "prompt", "go")],
      messages: [message(1)],
      decisions: [decision(1)],
    });
    expect(session?.agent.skills).toEqual(["renderer-change"]);
    expect(session?.events).toHaveLength(1);
    expect(session?.messages).toHaveLength(1);
    expect(session?.decisions).toHaveLength(1);
  });

  it("refuses a body without an agent, and treats missing lists as empty", () => {
    expect(asSession(null)).toBeNull();
    expect(asSession({ events: [] })).toBeNull();
    const bare = asSession({ agent: { id: "w-3f2a", name: "tests" } });
    expect(bare).toMatchObject({ events: [], messages: [], decisions: [] });
    expect(bare?.agent).toMatchObject({ skills: null, owned_paths: null });
  });
});
