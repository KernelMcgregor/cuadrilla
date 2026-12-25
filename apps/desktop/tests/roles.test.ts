import { describe, expect, it } from "vitest";

import {
  BLANK,
  fieldsOf,
  formOf,
  mistake,
  modelFamily,
  readTools,
  setups,
  toolsText,
  withSetup,
  type RoleRow,
} from "../src/renderer/workflows/roles";
import { live } from "./fixtures/live";

const ROW: RoleRow = {
  name: "frontend",
  origin: "repo",
  file: ".agents/roles/frontend.md",
  description: "UI work",
  instructions: "Use the components.",
  program: "claude",
  model: "sonnet",
  advisor: "opus",
  effort: "medium",
  owns: ["packages/ui/**", "README.md"],
  tools: ["Read", "Edit"],
  skills: ["a11y-review"],
  used_by: [],
};

describe("a role's form", () => {
  it("holds the lists as text, and gives them back", () => {
    const form = formOf(ROW);
    expect([form.owns, form.tools]).toEqual([
      "packages/ui/**, README.md",
      "Read, Edit · skills: a11y-review",
    ]);
    const { name: _, origin: _o, file: _f, used_by: _u, ...fields } = ROW;
    expect(fieldsOf(form)).toEqual(fields);
  });

  it("reads tools and skills however they are written", () => {
    expect(readTools("")).toEqual({ tools: [], skills: [] });
    expect(readTools("Read,Bash")).toEqual({ tools: ["Read", "Bash"], skills: [] });
    expect(readTools("skills: a, b")).toEqual({ tools: [], skills: ["a", "b"] });
    expect(readTools("Read Skills: a")).toEqual({ tools: ["Read"], skills: ["a"] });
    expect(toolsText([], ["a"])).toBe("skills: a");
  });

  it("offers each program and model, and what the role has besides", () => {
    const labels = (program: string, model: string) =>
      setups(live([]), { program, model }).map(([, label]) => label);
    expect(labels("claude", "opus")).toEqual([
      "Folder's default",
      "claude",
      "claude · Opus",
      "claude · Sonnet",
    ]);
    expect(labels("codex", "gpt-5.2").at(-1)).toBe("codex · GPT-5.2");
    expect(labels("", "sonnet").at(-1)).toBe("Sonnet");
  });

  it("drops what another program does not take", () => {
    const codex = { name: "codex", models: [], efforts: ["low"] };
    const state = live([], { providers: [...live([]).providers, codex] });
    const form = { ...BLANK, program: "claude", advisor: "opus", effort: "high" };
    const setup = { program: "codex", model: "" };
    expect(withSetup(state, form, setup)).toMatchObject({ ...setup, advisor: "", effort: "" });
    expect(withSetup(state, form, { program: "claude", model: "opus" })).toMatchObject({
      advisor: "opus",
      effort: "high",
    });
  });
});

it("names a model's family", () => {
  expect(["opus", "claude-sonnet-5-5", "gpt-5.2", "opusplan"].map(modelFamily)).toEqual([
    "Opus",
    "Sonnet",
    "GPT-5.2",
    "Opusplan",
  ]);
});

it("puts a save's error at its field", () => {
  expect(mistake("owns: no patterns")).toEqual({ field: "owns", message: "no patterns" });
  expect(mistake("skills: one: two")).toEqual({ field: "tools", message: "one: two" });
  expect(mistake("program: unknown")).toEqual({ field: "model", message: "unknown" });
  expect(mistake("disk: full")).toEqual({ field: null, message: "disk: full" });
});
