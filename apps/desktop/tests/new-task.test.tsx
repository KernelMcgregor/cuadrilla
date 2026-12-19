// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LiveState } from "../src/renderer/tasks/state";
import { NewTaskDialog } from "../src/renderer/tasks/NewTaskDialog";
import { fakeDictation } from "./fixtures/dictation";
import { live } from "./fixtures/live";

afterEach(cleanup);

const TWO: LiveState = live([], {
  projects: [
    { name: "my-app", path: "~/src/my-app", base_branch: "main", agents: [] },
    { name: "my-api", path: "~/src/my-api", base_branch: "develop", agents: [] },
  ],
});

function setup(state: LiveState = TWO) {
  const call = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ agent_id: "lead-1a2b" }));
  const onClose = vi.fn();
  window.openfleet = {
    ...window.openfleet,
    dictation: fakeDictation().api,
    agentd: {
      call: call as never,
      current: async () => null,
      onState: () => () => {},
      watchEvents: () => () => {},
    },
  };
  render(<NewTaskDialog state={state} onClose={onClose} />);
  const dialog = screen.getByRole("dialog", { name: "New task" });
  return { call, onClose, dialog, user: userEvent.setup() };
}

describe("NewTaskDialog", () => {
  it("starts on the first project, its base branch and the default workflow", () => {
    const { dialog } = setup();
    expect((within(dialog).getByLabelText("Project") as HTMLSelectElement).value).toBe("my-app");
    expect((within(dialog).getByLabelText("Base branch") as HTMLInputElement).value).toBe("main");
    const workflow = within(dialog).getByLabelText("Workflow") as HTMLSelectElement;
    expect([...workflow.options].map((o) => o.textContent)).toEqual(["Default"]);
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Task"));
  });

  it("follows the project's base branch until the field is edited", async () => {
    const { dialog, user } = setup();
    await user.selectOptions(within(dialog).getByLabelText("Project"), "my-api");
    const base = within(dialog).getByLabelText("Base branch") as HTMLInputElement;
    expect(base.value).toBe("develop");
    await user.clear(base);
    await user.type(base, "release");
    await user.selectOptions(within(dialog).getByLabelText("Project"), "my-app");
    expect(base.value).toBe("release");
  });

  it("creates the task's lead in a worktree of its own", async () => {
    const { dialog, user, call, onClose } = setup();
    await user.selectOptions(within(dialog).getByLabelText("Project"), "my-api");
    await user.type(within(dialog).getByLabelText("Task"), "Fix the login form");
    await user.click(within(dialog).getByRole("button", { name: "Start task" }));
    expect(call).toHaveBeenCalledWith("POST", "/api/agents", {
      project: "my-api",
      task: "Fix the login form",
      role: "lead",
      worktree: true,
      base: "develop",
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("needs a task", async () => {
    const { dialog, user, call } = setup();
    const start = within(dialog).getByRole("button", { name: "Start task" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    await user.type(within(dialog).getByLabelText("Task"), "   ");
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(call).not.toHaveBeenCalled();
  });

  it("shows agentd's error and stays open", async () => {
    const { dialog, user, call, onClose } = setup();
    call.mockRejectedValueOnce(new Error("no branch 'nope' in my-app"));
    await user.type(within(dialog).getByLabelText("Task"), "Fix it");
    await user.click(within(dialog).getByRole("button", { name: "Start task" }));
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "no branch 'nope' in my-app",
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Cancel and on Escape", async () => {
    const { dialog, user, onClose } = setup();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("stays open while the task is being started", async () => {
    const { dialog, user, call, onClose } = setup();
    let answer: (value: unknown) => void = () => {};
    call.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await user.type(within(dialog).getByLabelText("Task"), "Fix it");
    await user.click(within(dialog).getByRole("button", { name: "Start task" }));
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(
      (within(dialog).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    answer({ agent_id: "lead-1a2b" });
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("keeps Tab inside the dialog", async () => {
    const { dialog, user } = setup();
    await user.type(within(dialog).getByLabelText("Task"), "Fix it");
    const start = within(dialog).getByRole("button", { name: "Start task" });
    start.focus();
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Project"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(start);
  });

  it("asks for a project first when there is none", () => {
    const { dialog } = setup(live([], { projects: [] }));
    expect(within(dialog).getByText(/Add a project first/)).toBeTruthy();
    expect(
      (within(dialog).getByRole("button", { name: "Start task" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
