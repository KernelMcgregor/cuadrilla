// @vitest-environment jsdom
// Settings > Folder: the program the folder's chats run on, and their model and effort on it.

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceStatus } from "../src/main/service";
import { FolderSettings } from "../src/renderer/settings/FolderSettings";
import type { LiveState } from "../src/renderer/tasks/state";
import { live } from "./fixtures/live";

const RUNNING: ServiceStatus = {
  state: "running",
  port: 8790,
  version: "0.1.0",
  owned: true,
  pid: 42,
  error: null,
};

/** Claude and Codex signed in, OpenCode not. The folder runs on Claude, with Sonnet; your
 *  settings give Claude's chats high effort, and the folder's workers Haiku. */
function programs(): LiveState {
  const state = live([], {
    providers: [
      {
        name: "claude",
        label: "Claude Code",
        usable: true,
        models: [
          { value: "opus", label: "Opus" },
          { value: "sonnet", label: "Sonnet" },
        ],
        efforts: ["low", "high"],
      },
      {
        name: "codex",
        label: "Codex",
        usable: true,
        models: [{ value: "gpt-6", label: "GPT-6" }],
        efforts: [],
      },
      { name: "opencode", label: "OpenCode", usable: false, models: [], efforts: [] },
    ],
    settings: {
      global: { lead: { claude: { effort: "high" } } },
      projects: {
        "my-app": {
          lead: { claude: { model: "sonnet" } },
          worker: { claude: { model: "haiku" } },
          archive_after_hours: 4,
        },
      },
    },
  });
  state.projects[0].default_provider = "claude";
  return state;
}

let call: ReturnType<typeof vi.fn>;
let push: (state: LiveState) => void;

function setup(state: LiveState) {
  window.openfleet = {
    ...window.openfleet,
    service: { status: async () => RUNNING, onStatus: () => () => {} },
    agentd: {
      call: call as never,
      current: async () => state,
      onState: (callback: (raw: unknown) => void) => {
        push = callback;
        return () => {};
      },
      watchEvents: () => () => {},
      watchChat: () => () => {},
    },
  } as typeof window.openfleet;
  render(<FolderSettings />);
  return userEvent.setup();
}

const select = (name: string) => screen.getByRole<HTMLSelectElement>("combobox", { name });
const options = (name: string) => [...select(name).options].map((option) => option.textContent);

beforeEach(() => {
  call = vi.fn(async () => ({}));
});

afterEach(() => {
  cleanup();
});

describe("FolderSettings", () => {
  it("shows the folder's program, and its model and effort over yours", async () => {
    setup(programs());
    expect((await screen.findByRole<HTMLSelectElement>("combobox", { name: "Program" })).value).toBe(
      "claude",
    );
    expect(options("Program")).toEqual(["Claude Code", "Codex"]);
    expect(select("Model").value).toBe("sonnet");
    expect(options("Model")).toEqual(["Default (the program's own)", "Opus", "Sonnet"]);
    expect(select("Effort").value).toBe("");
    expect(options("Effort")).toEqual(["Default (yours: high)", "low", "high"]);
  });

  it("sets the folder's program", async () => {
    const user = setup(programs());
    await user.selectOptions(await screen.findByRole("combobox", { name: "Program" }), "codex");
    expect(call).toHaveBeenCalledWith("POST", "/api/projects/my-app/provider", {
      provider: "codex",
    });
    // Codex's models, and no effort to pick.
    expect(options("Model")).toEqual(["Default (the program's own)", "GPT-6"]);
    expect(screen.queryByRole("combobox", { name: "Effort" })).toBeNull();
  });

  it("sets the model and effort, keeping the folder's other settings", async () => {
    const user = setup(programs());
    await user.selectOptions(await screen.findByRole("combobox", { name: "Effort" }), "low");
    expect(call).toHaveBeenLastCalledWith("POST", "/api/settings", {
      project: "my-app",
      data: {
        lead: { claude: { model: "sonnet", effort: "low" } },
        worker: { claude: { model: "haiku" } },
      },
    });
    expect(select("Effort").value).toBe("low");

    await user.selectOptions(select("Model"), "");
    expect(call).toHaveBeenLastCalledWith("POST", "/api/settings", {
      project: "my-app",
      data: { lead: { claude: { effort: "low" } }, worker: { claude: { model: "haiku" } } },
    });
  });

  it("shows the live state once it has the change", async () => {
    const user = setup(programs());
    await user.selectOptions(await screen.findByRole("combobox", { name: "Model" }), "opus");
    const changed = programs();
    changed.settings!.projects!["my-app"].lead = { claude: { model: "opus" } };
    act(() => push(changed));
    await waitFor(() => expect(select("Model").value).toBe("opus"));
    // Another change, made elsewhere, shows too.
    const later = programs();
    later.settings!.projects!["my-app"].lead = {};
    act(() => push(later));
    await waitFor(() => expect(select("Model").value).toBe(""));
  });

  it("says why the service refused, and shows what is stored", async () => {
    call = vi.fn(async () => {
      throw new Error("codex is not available: not signed in");
    });
    const user = setup(programs());
    await user.selectOptions(await screen.findByRole("combobox", { name: "Program" }), "codex");
    expect((await screen.findByRole("alert")).textContent).toContain("codex is not available");
    expect(select("Program").value).toBe("claude");
  });

  it("offers nothing before a program is signed in", async () => {
    const state = programs();
    state.providers = state.providers.map((each) => ({ ...each, usable: false }));
    setup(state);
    expect(await screen.findByText("No program is installed and signed in yet.")).toBeTruthy();
  });
});
