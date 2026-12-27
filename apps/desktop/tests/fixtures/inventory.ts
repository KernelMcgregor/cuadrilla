import type { Inventory, SkillRow } from "../../src/renderer/skills/inventory";

export const skill = (file: string, fields: Partial<SkillRow> = {}): SkillRow => {
  const folder = file.replace(/\/SKILL\.md$/, "");
  const name = folder.replace(/^.*\//, "");
  return {
    name,
    description: `Does ${name}.`,
    source: file.startsWith("~") ? { kind: "user" } : { kind: "repo", repo: "my-app" },
    file,
    path: file.replace(/^~/, "/home/you").replace(/^\./, "/src/my-app/."),
    files: [file],
    harnesses: ["claude"],
    routable: true,
    editable: !file.startsWith("~"),
    ...fields,
  };
};

export const inventory = (fields: Partial<Inventory> = {}): Inventory => ({
  harnesses: [
    { id: "claude", label: "Claude Code" },
    { id: "codex", label: "Codex" },
    { id: "gemini", label: "Gemini CLI" },
    { id: "copilot", label: "GitHub Copilot" },
  ],
  skills: [],
  instructions: [],
  hooks: [],
  mcp_servers: [],
  tools: [],
  roles: [],
  warnings: [],
  problems: [],
  ...fields,
});
