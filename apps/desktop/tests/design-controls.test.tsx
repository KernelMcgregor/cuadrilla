// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Badge, Dot } from "../src/renderer/design/Badge";
import { Button, IconButton } from "../src/renderer/design/Button";
import { Dialog } from "../src/renderer/design/Dialog";
import { Field } from "../src/renderer/design/Field";
import { Icon } from "../src/renderer/design/Icon";
import { List, ListRow } from "../src/renderer/design/List";
import { Menu } from "../src/renderer/design/Menu";
import { Segmented } from "../src/renderer/design/Segmented";
import { Tab, Tabs } from "../src/renderer/design/Tabs";

afterEach(cleanup);

const focused = () => document.activeElement;

describe("Button", () => {
  it("shows its variant and submits a form only when told to", async () => {
    const submit = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
    render(
      <form onSubmit={submit}>
        <Button>Cancel</Button>
        <Button variant="primary" type="submit">
          Save
        </Button>
      </form>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(submit).not.toHaveBeenCalled();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.dataset.variant).toBe("primary");
    await userEvent.click(save);
    expect(submit).toHaveBeenCalledOnce();
  });
});

describe("Icon and IconButton", () => {
  it("hides the drawing from screen readers and names the button", () => {
    const { container } = render(<Icon name="check" size="sm" />);
    expect(container.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    render(<IconButton icon="close" label="Close the tab" />);
    const button = screen.getByRole("button", { name: "Close the tab" });
    expect(button.querySelector('[data-icon="close"]')).not.toBeNull();
  });
});

describe("Field", () => {
  it("labels its input and describes it with the hint", () => {
    render(
      <Field label="Base branch" hint="Where the work merges">
        <input />
      </Field>,
    );
    const input = screen.getByRole("textbox", { name: "Base branch" });
    expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Where the work merges",
    );
    expect(input.getAttribute("aria-invalid")).toBeNull();
  });

  it("says what is wrong instead of the hint", () => {
    render(
      <Field label="Base branch" hint="Where the work merges" error="No such branch">
        <select />
      </Field>,
    );
    const select = screen.getByRole("combobox", { name: "Base branch" });
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("No such branch");
    expect(screen.queryByText("Where the work merges")).toBeNull();
  });
});

describe("Segmented", () => {
  it("presses the value and gives the one clicked", async () => {
    const change = vi.fn();
    render(
      <Segmented
        label="View"
        options={[
          ["form", "Form"],
          ["yaml", "YAML"],
        ]}
        value="form"
        onChange={change}
      />,
    );
    expect(screen.getByRole("group", { name: "View" })).toBeTruthy();
    expect(screen.getByRole("button", { pressed: true }).textContent).toBe("Form");
    await userEvent.click(screen.getByRole("button", { name: "YAML" }));
    expect(change).toHaveBeenCalledExactlyOnceWith("yaml");
  });
});

describe("Badge and Dot", () => {
  it("carry their tone, and none by default", () => {
    render(
      <>
        <Badge tone="failed">conflict</Badge>
        <Badge>spec</Badge>
        <Dot tone="working" data-testid="dot" />
      </>,
    );
    expect(screen.getByText("conflict").dataset.tone).toBe("failed");
    expect(screen.getByText("spec").dataset.tone).toBeUndefined();
    expect(screen.getByTestId("dot").dataset.tone).toBe("working");
  });
});

describe("List", () => {
  it("shows a row's parts, marks the selected one and picks by click", async () => {
    const pick = vi.fn();
    render(
      <List label="Chats">
        <ListRow title="Fix login" detail="2 of 5 steps" meta="4m" selected onClick={pick} />
        <ListRow title="Docs typo" />
      </List>,
    );
    expect(screen.getByRole("list", { name: "Chats" }).children).toHaveLength(2);
    const row = screen.getByRole("button", { name: /Fix login/ });
    expect(row.textContent).toBe("Fix login2 of 5 steps4m");
    expect(row.getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "Docs typo" }).getAttribute("aria-current")).toBeNull();
    await userEvent.click(row);
    expect(pick).toHaveBeenCalledOnce();
  });
});

describe("Tabs", () => {
  function Example() {
    const [selected, setSelected] = useState("Chat");
    return (
      <Tabs label="Parts">
        {["Chat", "Changes", "Terminal"].map((name) => (
          <Tab key={name} selected={name === selected} onClick={() => setSelected(name)}>
            {name}
          </Tab>
        ))}
      </Tabs>
    );
  }

  it("moves and selects with the arrows, Home and End, wrapping around", async () => {
    render(<Example />);
    await userEvent.tab();
    expect(focused()?.textContent).toBe("Chat");
    for (const [key, name] of [
      ["{ArrowRight}", "Changes"],
      ["{End}", "Terminal"],
      ["{ArrowRight}", "Chat"],
      ["{ArrowLeft}", "Terminal"],
      ["{Home}", "Chat"],
    ]) {
      await userEvent.keyboard(key);
      expect(focused()?.textContent).toBe(name);
      expect(screen.getByRole("tab", { selected: true }).textContent).toBe(name);
    }
  });

  it("takes one Tab stop", () => {
    render(<Example />);
    expect(screen.getAllByRole("tab").map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
  });
});

describe("Menu", () => {
  it("opens on its first item, moves with the arrows, closes on Escape and runs an item", async () => {
    const run = vi.fn();
    render(
      <Menu
        label="Actions"
        items={[
          ["Stop", run],
          ["Shared", run, true],
        ]}
      />,
    );
    const opener = screen.getByRole("button", { name: "Actions" });
    await userEvent.click(opener);
    expect(focused()?.textContent).toBe("Stop");
    await userEvent.keyboard("{ArrowUp}");
    const shared = screen.getByRole("menuitemcheckbox", { name: "Shared", checked: true });
    expect(focused()).toBe(shared);
    expect(shared.querySelector('[data-icon="check"]')).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(opener);
    await userEvent.click(screen.getByRole("menuitem", { name: "Stop" }));
    expect(run).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(focused()).toBe(opener);
  });

  it("closes on a click outside, and shows an item's shortcut and danger", async () => {
    const look = { keys: "⌘D", danger: true };
    render(
      <>
        <Menu label="Actions" items={[["Delete", () => {}, undefined, look]]} />
        <button type="button">Elsewhere</button>
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions" }));
    const item = screen.getByRole("menuitem", { name: "Delete" });
    expect(item.textContent).toBe("Delete⌘D");
    expect(item.dataset.danger).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Elsewhere" }));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("Tabs with buttons between them", () => {
  it("own only the tabs", () => {
    render(
      <Tabs label="Terminals">
        <Tab selected>one</Tab>
        <button>Close one</button>
        <Tab selected={false} id="two">
          two
        </Tab>
      </Tabs>,
    );
    const list = screen.getByRole("tablist", { name: "Terminals" });
    const tabs = screen.getAllByRole("tab");
    expect(list.getAttribute("aria-owns")).toBe(tabs.map((tab) => tab.id).join(" "));
    expect(tabs[1].id).toBe("two");
    expect(tabs[0].id).not.toBe("");
    expect(list.childElementCount).toBe(0);
  });
});

describe("Dialog", () => {
  function Example({ field = false }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        {open && (
          <Dialog title="New task" onClose={() => setOpen(false)}>
            <input aria-label="Task" autoFocus={field} />
            <button>Start</button>
          </Dialog>
        )}
      </>
    );
  }

  it("takes the focus, keeps Tab inside, and gives the focus back on Escape", async () => {
    render(<Example />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    const dialog = screen.getByRole("dialog", { name: "New task" });
    expect(focused()).toBe(dialog);
    screen.getByRole("button", { name: "Start" }).focus();
    await userEvent.tab();
    expect(focused()).toBe(screen.getByRole("button", { name: "Close" }));
    await userEvent.tab({ shift: true });
    expect(focused()?.textContent).toBe("Start");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(focused()?.textContent).toBe("Open");
  });

  it("keeps Tab inside from its own box, and when a link ends it", async () => {
    render(
      <>
        <button>Behind</button>
        <Dialog title="About" onClose={() => {}}>
          <button>Copy</button>
          <a href="#licences">Licences</a>
        </Dialog>
      </>,
    );
    expect(focused()).toBe(screen.getByRole("dialog", { name: "About" }));
    await userEvent.tab({ shift: true });
    expect(focused()?.textContent).toBe("Licences");
    await userEvent.tab();
    expect(focused()).toBe(screen.getByRole("button", { name: "Close" }));
  });

  it("leaves the focus on a field that took it", async () => {
    render(<Example field />);
    await userEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(focused()).toBe(screen.getByRole("textbox", { name: "Task" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(focused()?.textContent).toBe("Open");
  });
});
