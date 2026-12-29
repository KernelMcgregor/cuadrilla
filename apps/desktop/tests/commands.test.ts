import { describe, expect, it } from "vitest";

import { commandNames } from "../src/renderer/chat/commands";
import { batchText } from "../src/renderer/chat/record";
import { ran } from "./fixtures/record";

describe("commandNames", () => {
  it.each([
    ["cd /Users/sam/.orchestrator/worktrees/my-app/w-1 && grep -rn 'a | b' src | head -5", ["grep"]],
    ["sed -n '1,20p' src/a.ts; sed -n 1p b.ts", ["sed"]],
    ["cargo clippy --all", ["cargo clippy"]],
    ["pnpm vitest NumberRoll", ["pnpm vitest NumberRoll"]],
    ["tsc --noEmit", ["tsc"]],
    ["npm run lint && npm test", ["npm run lint", "npm test"]],
    ["git -C /tmp/x commit -m 'fix; the rest'", ["git commit"]],
    ["git add src/a.ts", ["git add"]],
    ["CI=1 uv run pytest -n 2 tests/test_a.py 2>&1 | tail -3", ["pytest"]],
    ["timeout 60 npx --yes vitest run", ["vitest"]],
    ["pnpm --filter @my-app/web exec vitest run", ["vitest"]],
    ["python3 -m pytest", ["pytest"]],
    ["python3 scripts/seed.py --all", ["python3 seed.py"]],
    ["python3 - <<'EOF'\nimport os; print(1)\nEOF\nls", ["python3", "ls"]],
    ["bash -lc 'cd x && ls -la'", ["ls"]],
    ["/usr/bin/grep x y", ["grep"]],
    ['for f in *.js; do node --check "$f"; done', ["node"]],
    ["echo $(git log | head -1)", ["echo"]],
    ["(cd web && make build)", ["make build"]],
    ["# look first\nls", ["ls"]],
    ["cd src", ["cd"]],
    ["'unclosed", ["unclosed"]],
    ["", []],
  ])("%s", (line, names) => {
    expect(commandNames(line)).toEqual(names);
  });
});

describe("batchText", () => {
  it("says each command once, with the tests that passed", () => {
    const test = { ...ran(4, "cd x && uv run pytest", { output: "31 passed in 2s" }), kind: "test" };
    const batch = [ran(1, "grep a b"), ran(2, "sed -n 1p b"), ran(3, "cd x && grep c d"), test];
    expect(batchText(batch)).toBe("grep, sed, pytest (31)");
  });
});
