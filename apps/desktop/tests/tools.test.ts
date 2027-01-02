// What an agent did with a tool, in words (chat/tools.ts).

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { toolNow, toolsUsed } from "../src/renderer/chat/tools";

describe("toolsUsed", () => {
  it("says what cuadrilla's own tools did, as each program names them", () => {
    for (const tool of ["mcp__orch__step_result", "orch.step_result", "orch_step_result"]) {
      expect(toolsUsed([tool])).toBe("reported the step's result");
    }
  });

  it("calls other tools by their names, each once, before what the own ones did", () => {
    expect(toolsUsed(["Read", "mcp__orch__read_inbox", "Grep", "Read"])).toBe(
      "used Read, Grep and read its messages",
    );
    expect(toolsUsed(["mcp__orch__spawn_agent", "mcp__orch__wait_for_agents", "Read"])).toBe(
      "used Read, started an agent and waited for its agents",
    );
    expect(toolsUsed(["mcp__linear__get_issue"])).toBe("used get_issue (linear)");
    expect(toolsUsed(["mcp__orch__toString"])).toBe("used toString (orch)");
  });

  it("has words for every tool of the service", () => {
    const server = join(__dirname, "../../../services/agentd/src/agentd/mcp_server.py");
    const tools = [
      ...readFileSync(server, "utf8").matchAll(/^@server\.tool\(.*\)\n(?:async )?def (\w+)/gm),
    ].map(([, name]) => name);
    expect(tools.length).toBeGreaterThan(20);
    expect(tools.filter((name) => toolsUsed([`mcp__orch__${name}`]).startsWith("used "))).toEqual([]);
  });
});

describe("toolNow", () => {
  it("says what the agent is doing", () => {
    expect(toolNow("mcp__orch__step_result")).toEqual(["reporting", "the step's result"]);
    expect(toolNow("Read")).toEqual(["using", "Read"]);
    expect(toolNow(null)).toEqual(["using", "a tool"]);
  });
});
