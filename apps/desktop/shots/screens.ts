// The screens of docs/design/, how a shot reaches each one in the demo project, and the
// renderer folders each one draws on, so CI shoots only the screens a pull request changes.

import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";

import { size } from "./capture";
import { wider } from "./sideways";

/** Which window a screen is shot in: the demo's OpenTicker at the moment of most screens
 *  (`main`), the same project later, when Number roll has opened its pull request (`later`),
 *  the same with nothing learned, spent or tracked (`empty`), the folder without Git
 *  (`no-git`), the folder of two repos (`two-repos`), one worked hands-on, with skills, hooks
 *  and MCP servers (`hands-on`), the same folder with a chat four agents worked on and committed
 *  (`easy`), that chat while one of them still works (`easy-working`), `easy` with files not
 *  committed in every place (`by-task`), `easy` with your checkout on other branches, to commit
 *  and push (`commit-to`), `easy` while main is merged into the chat's branch
 *  (`conflicts`), Ethera with a third repo and a develop ahead of main (`release`), the same where a
 *  chat asks to open its pull requests (`quick-action`), a chat of Ethera that asks for two changes
 *  outside the code (`outside-change`), Ethera where a chat drafts an issue (`issue-draft`), `easy` with a develop, a release branch and
 *  work to move between them (`move`), Ethera's chat with its plan drawn and waiting (`diagram-plan`) or with
 *  what it changed drawn (`diagram-changed`), Ethera with its map (`diagram-map`), Ethera with a chat whose
 *  copy of frontend could not be set up (`setup`), or no folder at all (`welcome`). */
export type Scene =
  | "main"
  | "later"
  | "empty"
  | "no-git"
  | "two-repos"
  | "hands-on"
  | "easy"
  | "easy-working"
  | "by-task"
  | "commit-to"
  | "conflicts"
  | "release"
  | "move"
  | "quick-action"
  | "outside-change"
  | "issue-draft"
  | "diagram-plan"
  | "diagram-changed"
  | "diagram-map"
  | "setup"
  | "welcome";

export interface Screen {
  /** The design image's name without `.png`, as in docs/design/. */
  name: string;
  scene: Scene;
  /** Renderer folders under src/renderer/ the screen draws on, besides those of every screen. */
  uses: string[];
  /** Brings the screen up, from the scene's window as it opened. */
  show: (page: Page, context: Context) => Promise<void>;
  /** Why the shot can't show the screen yet, if it can't: the app has nowhere to go. */
  missing?: string;
  /** The screen it is shot as, meanwhile: its shot of the same run is this one's too. */
  like?: string;
  /** Shot at 1280, 1600 and 2560 wide too, as `<name>.<width>.png`: how it uses the room, and
   *  that nothing in it scrolls sideways. */
  widths?: true;
  /** It changes the project, so it is shot after the scene's screens that show it as it was. */
  changes?: true;
}

/** What a scene's shots have besides the window: the app, for the preview's own page. */
export interface Context {
  app: ElectronApplication;
}

/** A small window, a common one and a wide screen. */
export const WIDTHS = [1280, 1600, 2560];

/** Renderer files every screen draws on: a change here changes every screen. */
export const SHARED = ["App.tsx", "main.tsx", "index.html", "styles.css", "env.d.ts", "public", "design", "layout"];

const views = (page: Page) => page.getByRole("navigation", { name: "Views" });
const chats = (page: Page) => page.getByRole("region", { name: "Chats", exact: true });

async function view(page: Page, title: string): Promise<void> {
  await views(page).getByRole("button", { name: title }).click();
  // The Workflows library has a heading of its own with the view's name.
  await expect(page.getByRole("heading", { name: title, level: 2 }).first()).toBeVisible();
}

async function chat(page: Page, title: string): Promise<void> {
  await views(page).getByRole("button", { name: "Chats" }).click();
  await chats(page).getByRole("listitem").filter({ hasText: title }).getByRole("button").first().click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
}

async function tab(page: Page, chatTitle: string, title: RegExp): Promise<void> {
  await chat(page, chatTitle);
  const wanted = page.getByRole("tab", { name: title });
  if ((await wanted.count()) === 0) {
    // A tab the chat doesn't show by itself, as the design shows it: added from the + menu.
    await page.getByRole("button", { name: "Add a tab" }).click();
    await page.getByRole("menuitem", { name: title }).click();
  }
  await wanted.click();
  await expect(wanted).toHaveAttribute("aria-selected", "true");
}

/** Points at the preview's first `selector`, `from` its corner, until the box about it shows. */
async function pickElement(
  page: Page,
  app: ElectronApplication,
  selector: string,
  from: { x: number; y: number },
): Promise<Locator> {
  const picker = page.getByRole("button", { name: "Pick an element" });
  const ask = page.getByRole("dialog", { name: "Change this element" });
  await expect(picker).toBeEnabled();
  await picker.click();
  // Clicked, as a mouse would, until the inspector is on and takes it.
  await expect(async () => {
    await app.evaluate(
      async ({ webContents }, { selector, from }) => {
        const site = webContents.getAllWebContents().find((c) => /^http:\/\/localhost:/.test(c.getURL()));
        if (!site) return;
        const box = (await site.executeJavaScript(
          `(({ x, y }) => ({ x, y }))(document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect())`,
        )) as { x: number; y: number };
        const at = { x: Math.round(box.x + from.x), y: Math.round(box.y + from.y) };
        site.sendInputEvent({ type: "mouseMove", ...at });
        site.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount: 1 });
        site.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount: 1 });
      },
      { selector, from },
    );
    await expect(ask).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
  return ask;
}

/** Number roll's Terminal tab with `pnpm dev` in it, once the service has found its server. */
async function devServer(page: Page): Promise<Locator> {
  await tab(page, NUMBER_ROLL, /^Terminal$/);
  const terminal = page.locator(".xterm").first();
  const open = page.getByRole("button", { name: "Open a terminal" });
  await expect(terminal.or(open)).toBeVisible();
  if (await open.isVisible()) {
    await open.click();
    await expect(terminal).toContainText("(chat/number-roll) $");
    await terminal.click();
    await page.keyboard.type("pnpm dev");
    await page.keyboard.press("Enter");
    await expect(terminal).toContainText("hmr update /src/Ticker.ts");
  }
  // The service looks for servers every few seconds.
  await expect(page.getByRole("article", { name: /^Port \d+$/ })).toBeVisible({ timeout: 30_000 });
  return terminal;
}

const NUMBER_ROLL = "Number roll for scores";

/** The chat with every tab of the design, those that don't apply to the demo's chat too. */
async function everyTab(page: Page, chatTitle: string): Promise<void> {
  await tab(page, chatTitle, /^Preview$/);
  await tab(page, chatTitle, /^Plan$/);
  await tab(page, chatTitle, /^Chat$/);
}

const conversation = (page: Page) => page.getByRole("list", { name: "Conversation" });

/** The conversation from its start, as the design shows it; it opens at its end. */
async function fromTheTop(page: Page): Promise<void> {
  await expect(conversation(page).getByRole("listitem").first()).toBeVisible();
  await page.mouse.move(700, 20); // off it: its scrollbar shows under the pointer
  await conversation(page).evaluate((log) => log.scrollTo({ top: 0 }));
}

/** Opens the first turn of the agent, which is folded once it is over. */
async function openTurn(page: Page, agent: string): Promise<void> {
  await conversation(page).getByRole("button", { name: `What ${agent} did` }).first().click();
}

/** Number roll's chat as screen 1 has it, which is also under Settings, the palette and the Inbox. */
async function busyChat(page: Page): Promise<void> {
  await everyTab(page, NUMBER_ROLL);
  await openTurn(page, "core");
  await page.getByRole("button", { name: "Changed lines of events.rs" }).click();
  await fromTheTop(page);
}

export const SCREENS: Screen[] = [
  {
    name: "01-chat-busy",
    scene: "main",
    uses: ["chat", "chats"],
    show: async (page) => {
      await busyChat(page);
    },
  },
  {
    name: "02-chat-new",
    scene: "main",
    uses: ["chats"],
    // Screen 25 replaced its menus: here, the workflows in the settings button's panel.
    show: async (page) => {
      await newChat(page);
      await page.getByRole("dialog", { name: "Chat settings" }).getByRole("button", { name: /^Workflow/ }).click();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "03-chat-one-agent",
    scene: "main",
    uses: ["chat", "chats"],
    show: async (page) => {
      await everyTab(page, NUMBER_ROLL);
      await page
        .getByRole("complementary", { name: "Progress" })
        .getByRole("button", { name: "renderer" })
        .click();
      await fromTheTop(page);
    },
  },
  {
    name: "04-tab-team",
    scene: "main",
    uses: ["team", "chats"],
    show: (page) => tab(page, NUMBER_ROLL, /^Team/),
  },
  {
    name: "05-tab-changes",
    scene: "main",
    uses: ["changes", "chats"],
    show: async (page) => {
      await tab(page, NUMBER_ROLL, /^Changes/);
      await page.getByRole("button", { name: /NumberRoll\.ts/ }).first().click();
      await page.getByRole("button", { name: "Comment on line 12" }).click();
      await page
        .getByRole("textbox", { name: "Your comment on line 12" })
        .fill("Make the price roll 9 wide; we show cents.");
      // Neither the pointer nor the focus is on the design's window.
      await page.getByRole("textbox", { name: "Your comment on line 12" }).blur();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "06-tab-terminal",
    scene: "main",
    uses: ["terminal", "chats"],
    widths: true,
    show: async (page) => {
      const terminal = await devServer(page);
      const pills = page.getByRole("tablist", { name: "Terminals" }).locator("..");
      const another = pills.getByRole("button", { name: "+ New terminal" });
      await another.click();
      await expect(pills.getByRole("tab")).toHaveCount(2);
      await another.click();
      await expect(pills.getByRole("tab")).toHaveCount(3);
      await expect(terminal).toContainText("(chat/number-roll) $");
      await terminal.click();
      await page.keyboard.type("python");
      await page.keyboard.press("Enter");
      await expect(pills.getByRole("tab", { name: "python" })).toBeVisible();
      await pills.getByRole("tab", { name: "pnpm dev" }).click();
      await expect(terminal).toContainText("hmr update /src/Ticker.ts");
      await page.mouse.move(700, 700);
    },
  },
  {
    name: "07-tab-preview",
    scene: "main",
    uses: ["preview", "chats"],
    show: async (page, { app }) => {
      await devServer(page);
      await tab(page, NUMBER_ROLL, /^Preview$/);
      await page.getByRole("button", { name: /^Open localhost:/ }).click();
      await pickElement(page, app, ".value", { x: 20, y: 10 });
    },
  },
  {
    name: "08-tab-plan",
    scene: "main",
    uses: ["plan", "chats"],
    show: async (page) => {
      await tab(page, "Interruption queue", /^Plan/);
      const step = page.getByRole("list", { name: "Plan lines" }).getByRole("listitem").filter({ hasText: "Queue flagged" });
      await step.hover();
      await step.getByRole("button", { name: "Comment on step 2" }).click();
      await page.getByRole("textbox", { name: /^Comment on step 2/ }).fill("One banner is right, but keep the last 20 in a drawer.");
      await page.mouse.move(700, 800);
    },
  },
  {
    name: "09-tab-pull-request",
    scene: "later",
    uses: ["pr", "chats"],
    widths: true,
    show: (page) => tab(page, NUMBER_ROLL, /^Pull request/),
  },
  {
    name: "10-folder-without-git",
    scene: "no-git",
    uses: ["chat", "chats"],
    show: (page) => tab(page, "Retrain with December data", /^Chat$/),
  },
  {
    name: "11-workflow-run",
    scene: "main",
    uses: ["chat", "workflows", "chats"],
    widths: true,
    show: async (page) => {
      await everyTab(page, "Fix ESPN adapter");
      await expect(page.getByRole("region", { name: "Run of Spec, build, approve" })).toBeVisible();
    },
  },
  {
    name: "12-workflows-library",
    scene: "main",
    uses: ["workflows"],
    widths: true,
    show: async (page) => {
      await view(page, "Workflows");
      // The design has the pointer on this card.
      await page.getByRole("article", { name: "spec-build-approve" }).hover();
    },
  },
  {
    name: "13-workflow-editor",
    scene: "main",
    uses: ["workflows"],
    widths: true,
    show: async (page) => {
      await view(page, "Workflows");
      await page
        .getByRole("region", { name: "Workflow library" })
        .getByRole("article", { name: "spec-build-approve" })
        .getByRole("button", { name: "Spec, build, approve", exact: true })
        .click();
      const canvas = page.getByRole("region", { name: "Workflow editor" }).getByLabel("Workflow canvas");
      await canvas.getByText("Builder", { exact: true }).click();
      await page.mouse.move(700, 700);
    },
  },
  {
    name: "14-workflow-roles",
    scene: "main",
    uses: ["workflows"],
    widths: true,
    show: async (page) => {
      await view(page, "Workflows");
      await page.getByRole("button", { name: "Roles", exact: true }).click();
      await page.getByRole("list", { name: "Roles" }).getByRole("button", { name: /^frontend/ }).click();
      await expect(page.getByRole("form", { name: "frontend" })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "15-chat-in-review",
    scene: "main",
    uses: ["chat", "chats"],
    show: async (page) => {
      await everyTab(page, "Team logos in the score row");
      await chats(page)
        .getByRole("button", { name: /^(In review )?Team logos in the score row/ })
        .first()
        .click({ button: "right", position: { x: 180, y: 36 } });
    },
  },
  {
    name: "16-view-source-control",
    scene: "main",
    uses: ["source", "graph"],
    show: async (page) => {
      await view(page, "Source control");
      // Screen 45 took its graph to the History page: here, the changes' sidebar.
      await expect(page.getByRole("region", { name: "Pull requests" })).toContainText("#66");
    },
  },
  {
    name: "17-view-issues",
    scene: "main",
    uses: ["issues"],
    widths: true,
    show: async (page) => {
      await view(page, "Issues");
      await page.getByRole("group", { name: "Layout" }).getByRole("button", { name: "List" }).click();
    },
  },
  {
    name: "18-view-board",
    scene: "main",
    uses: ["issues"],
    widths: true,
    show: async (page) => {
      await view(page, "Issues");
      await page.getByRole("group", { name: "Layout" }).getByRole("button", { name: "Board" }).click();
      // #70 is moved while the board looks on, with the chat of the design's renderer on it.
      await expect(page.getByRole("button", { name: /#70/ })).toBeVisible();
      await page.evaluate(async () => {
        await window.openfleet.issues.link("github", "70", "number-roll");
        await window.openfleet.issues.setStatus("github", "70", "In progress");
      });
      await expect(page.getByText("moved just now")).toBeVisible();
      await page.getByRole("button", { name: "Columns and statuses" }).click();
      await page.mouse.move(640, 700);
    },
    changes: true,
  },
  {
    name: "19-view-memory",
    scene: "main",
    uses: ["memory"],
    widths: true,
    show: (page) => view(page, "Memory"),
  },
  {
    name: "20-view-usage",
    scene: "main",
    uses: ["usage", "ledger"],
    widths: true,
    show: (page) => view(page, "Usage"),
  },
  {
    name: "21-app-welcome",
    scene: "welcome",
    uses: ["welcome"],
    widths: true,
    show: async (page) => {
      await expect(page.getByRole("button", { name: "Open folder…" })).toBeVisible();
    },
  },
  {
    name: "22-app-settings",
    scene: "main",
    uses: ["settings", "chat", "chats"],
    widths: true,
    show: async (page) => {
      await busyChat(page);
      await views(page).getByRole("button", { name: "Settings" }).click();
      const dialog = page.getByRole("dialog", { name: "Settings" });
      await dialog.getByRole("button", { name: "Appearance" }).click();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "23-app-command-palette",
    scene: "main",
    uses: ["palette", "chat", "chats"],
    widths: true,
    show: async (page) => {
      await busyChat(page);
      await page.keyboard.press("Meta+k");
      await page
        .getByRole("dialog", { name: "Command palette" })
        .getByRole("combobox")
        .fill("roll");
    },
  },
  {
    name: "24-app-dark-inbox",
    scene: "main",
    uses: ["inbox", "chat", "chats"],
    widths: true,
    show: async (page) => {
      await busyChat(page);
      await page.getByRole("button", { name: /^Inbox/ }).click();
      await expect(page.getByRole("dialog", { name: "Inbox" })).toBeVisible();
    },
  },
];

/** New chat, where the window opens, with a message written and the composer's settings open. */
async function newChat(page: Page): Promise<void> {
  const form = page.getByRole("form", { name: "New chat" });
  await form
    .getByRole("textbox", { name: "Message" })
    .fill("Prices flash white for a frame when the socket reconnects");
  await form.getByRole("button", { name: /^Runs with: Opus/ }).click();
  await page.mouse.move(0, 0);
}

SCREENS.push(
  {
    name: "25-new-chat-settings",
    scene: "main",
    uses: ["chats"],
    show: newChat,
  },
  {
    name: "26-empty-memory",
    scene: "empty",
    uses: ["memory"],
    widths: true,
    show: (page) => view(page, "Memory"),
  },
  {
    name: "27-empty-issues",
    scene: "empty",
    uses: ["issues"],
    widths: true,
    show: (page) => view(page, "Issues"),
  },
  {
    name: "28-empty-usage",
    scene: "empty",
    uses: ["usage", "ledger"],
    widths: true,
    show: (page) => view(page, "Usage"),
  },
  {
    name: "29-source-two-repos",
    scene: "two-repos",
    uses: ["source", "graph"],
    show: async (page) => {
      await view(page, "Source control");
      const staged = page.getByRole("region", { name: "Staged" });
      await staged.getByRole("button", { name: "client.ts frontend/src/api", exact: true }).click();
      await expect(page.locator(".diff-editor")).toContainText("credentials");
      // Off the diff: its scrollbars show under the pointer.
      await page.mouse.move(700, 20);
      await staged.getByRole("button", { name: "client.ts frontend/src/api", exact: true }).blur();
    },
  },
  {
    name: "30-chat-two-repos",
    scene: "two-repos",
    uses: ["chat", "chats"],
    show: async (page) => {
      await tab(page, "Sign in with passkeys", /^Chat$/);
      await openTurn(page, "api");
      await page.getByRole("button", { name: "Changed lines of routes.rs" }).click();
      await fromTheTop(page);
    },
  },
);

async function skillsAndTools(page: Page): Promise<void> {
  await view(page, "Workflows");
  await page.getByRole("group", { name: "Page" }).getByRole("button", { name: "Skills" }).click();
  await expect(page.getByRole("region", { name: "Skills: This repo" })).toBeVisible();
  // An earlier screen may have left a skill open.
  const back = page.getByRole("button", { name: "Back", exact: true });
  if (await back.isVisible()) await back.click();
}

// Hands-on to hands-off (M11), approved 2026-12-26.
SCREENS.push(
  {
    name: "31-automation",
    scene: "main",
    uses: ["settings", "automation"],
    widths: true,
    // On OpenTicker, whose profile it changes: Ethera is Hands-on already.
    show: async (page) => {
      await views(page).getByRole("button", { name: "Settings" }).click();
      const dialog = page.getByRole("dialog", { name: "Settings" });
      await dialog.getByRole("button", { name: "Automation", exact: true }).click();
      const card = dialog.getByRole("button", { name: /^Hands-on/ });
      await card.click();
      await expect(page.getByRole("button", { name: "Automation: Hands-on" })).toBeAttached();
      await card.blur();
      await page.mouse.move(0, 0);
    },
    changes: true,
  },
  {
    name: "32-ready-to-test",
    scene: "hands-on",
    uses: ["preview", "chat", "chats"],
    show: async (page, { app }) => {
      await tab(page, "Invoice export to CSV", /^Chat$/);
      const bar = page.getByRole("region", { name: "Ready to test" });
      // Its commands start as the chat opens, and its page once the front end answers.
      await expect(bar).toContainText(/backend :\d+ · frontend :\d+/, { timeout: 30_000 });
      await page.getByRole("tab", { name: "Preview" }).click();
      await expect(page.getByRole("textbox", { name: "URL" })).toHaveValue(/\/invoices$/, { timeout: 30_000 });
      const ask = await pickElement(page, app, "button", { x: 40, y: 15 });
      const words = ask.getByRole("textbox", { name: "What to change" });
      await words.fill("Export only the filtered invoices, not all of them.");
      await words.blur();
    },
  },
  {
    name: "33-run-commands",
    scene: "hands-on",
    uses: ["terminal", "runs"],
    widths: true,
    show: async (page) => {
      // They start as the chat opens, as it is ready to test.
      await tab(page, "Invoice export to CSV", /^Chat$/);
      await expect(page.getByRole("region", { name: "Ready to test" })).toContainText(
        /backend :\d+ · frontend :\d+/,
        { timeout: 30_000 },
      );
      await tab(page, "Invoice export to CSV", /^Terminal$/);
      await page.getByRole("tab", { name: "Run commands" }).click();
      const pills = page.getByRole("tablist", { name: "Terminals" }).locator("..");
      for (const [at, repo] of ["backend", "frontend"].entries()) {
        await expect(page.getByRole("region", { name: repo }).locator(".xterm")).toContainText("localhost:");
        await pills.getByRole("button", { name: "+ New terminal" }).click();
        await page.getByRole("menuitem", { name: repo }).click();
        await expect(pills.getByRole("tab")).toHaveCount(at + 2);
        await pills.getByRole("tab", { name: "Run commands" }).click();
      }
      // The service looks for servers every few seconds.
      for (const repo of ["backend", "frontend"]) {
        await expect(page.getByRole("region", { name: repo }).getByRole("button", { name: /^:\d+$/ })).toBeVisible({ timeout: 30_000 });
      }
      await pills.getByRole("tab", { name: "Run commands" }).blur();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "34-commit-choose",
    scene: "hands-on",
    uses: ["changes"],
    show: async (page) => {
      await tab(page, "Invoice export to CSV", /^Changes/);
      await page.getByRole("button", { name: /InvoiceList\.tsx/ }).click();
      await page.getByRole("checkbox", { name: "Commit src/debug/mockInvoices.ts" }).click();
      await page.getByRole("checkbox", { name: "Commit hunk 3" }).click();
      // The draft has a first line only; the design's has been written on.
      const more = page.getByRole("textbox", { name: "Commit description" });
      await more.fill("Adds GET /invoices/export.csv with the list's filters, and an Export CSV button.");
      await more.blur();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "35-open-pr",
    scene: "two-repos",
    uses: ["chats"],
    show: async (page) => {
      await tab(page, "Sign in with passkeys", /^Chat$/);
      await page.locator(".chat-header").getByRole("button", { name: "Land" }).click();
      await page.getByRole("button", { name: "Open 2 pull requests…" }).click();
      const dialog = page.getByRole("dialog", { name: "Open pull request" });
      await expect(dialog.getByRole("button", { name: "Open 2 pull requests" })).toBeVisible();
      await dialog.getByRole("textbox", { name: "Title" }).blur();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "36-skills-and-tools",
    scene: "hands-on",
    uses: ["workflows", "skills"],
    show: async (page) => {
      await skillsAndTools(page);
      // The design has the pointer on this one.
      await page.getByRole("region", { name: "Skills: This repo" }).getByRole("button", { name: /^release/ }).hover();
    },
  },
  {
    name: "37-skill-view",
    scene: "hands-on",
    uses: ["workflows", "skills"],
    show: async (page) => {
      await skillsAndTools(page);
      await page.getByRole("button", { name: /^migrations/ }).click();
      await expect(page.getByRole("article", { name: "migrations" }).getByText("Steps")).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "38-skill-editor",
    scene: "hands-on",
    uses: ["workflows", "skills"],
    show: async (page) => {
      await skillsAndTools(page);
      await page.getByRole("button", { name: /^migrations/ }).click();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("toolbar", { name: "Formatting" })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "39-composer-profile",
    scene: "main",
    uses: ["chats", "automation"],
    show: newChat,
  },
  {
    // Its project is on Review, which the skill agrees with: only this chat has the conflict.
    name: "40-chat-skill-conflict",
    scene: "main",
    uses: ["chats", "automation"],
    show: async (page) => {
      await newChat(page);
      const panel = page.getByRole("dialog", { name: "Chat settings" });
      await panel.getByRole("button", { name: /^Profile/ }).click();
      await panel.getByRole("menuitemradio", { name: "Hands-on" }).click();
      await expect(panel.getByRole("switch", { name: /profile wins/ })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
);

/** The open chat's diagram, once its page has drawn it, with the list of what is `heading`. */
async function drawn(page: Page, heading: string): Promise<void> {
  await expect(page.getByRole("complementary", { name: heading })).toContainText("CSV export");
  const picture = page.frameLocator("iframe.diagram-frame").locator(".diagram-container > svg").first();
  await expect(picture).toContainText("Invoices router", { timeout: 30_000 });
  await page.mouse.move(0, 0);
}

/** How far the folder's guide got, as its layout has it once the window opens again. */
async function setGuide(page: Page, guide: number | "done"): Promise<void> {
  // The layout is saved 300 ms after a change.
  await page.waitForTimeout(500);
  await page.evaluate(async (guide) => {
    const folder = await window.openfleet.folder.current();
    const layout = (await window.openfleet.layout.load(folder!.path)) as object;
    await window.openfleet.layout.save(folder!.path, { ...layout, guide });
  }, guide);
}

const INVOICES = "Invoice export to CSV";

/** The chat four agents worked on, at rest, with a worker's turn open. */
async function inReview(page: Page): Promise<void> {
  await tab(page, INVOICES, /^Preview$/);
  await tab(page, INVOICES, /^Pull request$/);
  await tab(page, INVOICES, /^Chat$/);
  const card = page.getByRole("region", { name: "What happened" });
  await expect(card).toContainText("The reviewer found no blockers.");
  await expect(page.getByRole("complementary", { name: "Team" })).toContainText("14 min");
  await openTurn(page, "CSV export route");
}

/** Nothing in it scrolls sideways, on a small window or a wide one. */
async function fitsEveryWidth(page: Page, app: ElectronApplication, view: string): Promise<void> {
  for (const width of WIDTHS) {
    await size(app, width, 900);
    await expect.poll(() => wider(page, view), `scrolls sideways at ${width}`).toEqual([]);
  }
  await size(app, 1440, 900);
}

// Easy to follow (M12), approved 2026-12-29.
SCREENS.push(
  {
    name: "41-chat-what-happened",
    scene: "easy",
    uses: ["chat", "chats"],
    widths: true,
    show: async (page, { app }) => {
      await inReview(page);
      await fitsEveryWidth(page, app, ".conversation-view");
      await fromTheTop(page);
    },
  },
  {
    name: "42-chat-working-groups",
    scene: "easy-working",
    uses: ["chat", "chats"],
    show: async (page, { app }) => {
      await tab(page, INVOICES, /^Pull request$/);
      await tab(page, INVOICES, /^Chat$/);
      await page.getByRole("button", { name: "Changed lines of InvoiceList.tsx" }).click();
      await fitsEveryWidth(page, app, ".conversation-view");
      await fromTheTop(page);
    },
  },
  {
    name: "43-team-agent-detail",
    scene: "easy",
    uses: ["team", "chats", "chat"],
    widths: true,
    show: async (page, { app }) => {
      await tab(page, INVOICES, /^Team/);
      await expect(page.getByRole("region", { name: "Files it changed" })).toBeVisible();
      await fitsEveryWidth(page, app, ".team-view");
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "44-source-by-task",
    scene: "by-task",
    uses: ["source"],
    show: async (page) => {
      await view(page, "Source control");
      const chat = page.getByRole("region", { name: "Invoice export to CSV", exact: true });
      await chat.getByRole("button", { name: /^Invoice export to CSV/ }).click();
      await expect(chat.getByRole("img", { name: "Export button" }).first()).toBeVisible();
      await chat.getByRole("button", { name: /^invoices\.py/ }).click();
      const diff = page.getByRole("region", { name: "Diff of app/routers/invoices.py" });
      await diff.getByRole("button", { name: "Split" }).click();
      await page.getByRole("menuitemcheckbox", { name: "Inline" }).click();
      await expect(diff.locator(".diff-editor")).toContainText("EXPORT_LIMIT");
      await expect(diff.getByText("Changed by")).toBeVisible();
      await chat.getByRole("button", { name: /^invoices\.py/ }).blur();
      await page.mouse.move(700, 20);
    },
  },
  {
    name: "45-history-commit-detail",
    scene: "easy",
    uses: ["source", "graph"],
    widths: true,
    show: async (page) => {
      await view(page, "Source control");
      const repos = page.getByRole("region", { name: "Repositories" });
      await page.getByRole("button", { name: "History", exact: true }).click();
      await repos.getByRole("button", { name: /^backend/ }).click();
      const commits = page.getByRole("list", { name: "Commits" });
      // Whose they are is read after them.
      await expect(commits.getByRole("listitem").filter({ hasText: "Test the export route" })).toContainText("CSV export route");
      await commits.getByRole("button", { name: /^Add GET \/invoices\/export\.csv/ }).click();
      await expect(page.getByRole("list", { name: "Files changed" })).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "46-land-menu",
    scene: "easy",
    uses: ["chat", "chats"],
    changes: true, // it asks the remote where main is
    show: async (page, { app }) => {
      await tab(page, INVOICES, /^Preview$/);
      await tab(page, INVOICES, /^Pull request$/);
      await tab(page, INVOICES, /^Chat$/);
      await openTurn(page, "CSV export route");
      await fromTheTop(page);
      await page.locator(".chat-header").getByRole("button", { name: "Land" }).click();
      const land = page.getByRole("dialog", { name: "Land this chat's work" });
      await land.getByRole("radio", { name: "Merge into main" }).check();
      await expect(land.getByRole("button", { name: "Merge 2 repos into main" })).toBeEnabled();
      await fitsEveryWidth(page, app, ".land");
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "47-conflicts",
    scene: "conflicts",
    uses: ["conflicts", "chats", "source"],
    widths: true,
    show: async (page, { app }) => {
      await tab(page, INVOICES, /^Pull request$/);
      await tab(page, INVOICES, /^Conflicts/);
      const file = page.getByRole("region", { name: "Conflicts of app/routers/invoices.py" });
      const files = page.getByRole("region", { name: "Conflicted files" });
      await files.getByRole("button", { name: /^invoices\.py/ }).click();
      // The light and the dark shot are of the same project: chosen once, it stays so.
      const next = file.getByRole("button", { name: "Next ›" });
      if (await next.isEnabled()) await next.click();
      const both = file.getByRole("button", { name: "Keep both" });
      if (!(await file.getByRole("textbox", { name: "Result" }).isVisible())) await both.click();
      const result = file.getByRole("textbox", { name: "Result" });
      await result.fill(
        [
          "def export_invoices(q: InvoiceQuery = Depends(),",
          "                    team: Team = Depends(current_team)):",
          "    rows = invoices.search(q, team=team, limit=None)",
        ].join("\n"),
      );
      await result.blur();
      await expect(files.getByText("1 of 2 left")).toBeVisible();
      await fitsEveryWidth(page, app, ".conflicts");
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "48-skills-list-detail",
    scene: "hands-on",
    uses: ["workflows", "skills"],
    show: async (page) => {
      await skillsAndTools(page);
      await page.getByRole("button", { name: /^migrations/ }).click();
      await expect(page.getByRole("article", { name: "migrations" }).getByText("Steps")).toBeVisible();
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "49-width-1280",
    scene: "easy",
    uses: ["chat", "chats"],
    show: async (page, { app }) => {
      await inReview(page);
      await size(app, 1280, 800);
      await expect(page.getByRole("navigation", { name: "Chats, folded" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Team 4", exact: true })).toBeVisible();
      await fromTheTop(page);
    },
  },
  {
    name: "50-width-1920",
    scene: "easy",
    uses: ["chat", "chats", "team"],
    show: async (page, { app }) => {
      await inReview(page);
      await size(app, 1920, 1080);
      await page
        .getByRole("complementary", { name: "Team" })
        .getByRole("button", { name: "CSV export route" })
        .click();
      const pane = page.getByRole("complementary", { name: "Details: CSV export route" });
      await expect(pane.getByRole("region", { name: "Result" })).toBeVisible();
      await fromTheTop(page);
    },
  },
  {
    // The project has other chats, so the guide goes on from where it was left: its second step.
    name: "51-first-run-guide",
    scene: "easy-working",
    uses: ["guide", "chat", "chats"],
    show: async (page, { app }) => {
      await tab(page, INVOICES, /^Pull request$/);
      await tab(page, INVOICES, /^Chat$/);
      await setGuide(page, 1);
      const guide = page.getByRole("dialog", { name: "Who's working" });
      await page.reload();
      await chat(page, INVOICES);
      await expect(guide).toBeVisible();
      // Under the guide, which takes a click.
      await page.getByRole("button", { name: "Changed lines of InvoiceList.tsx" }).dispatchEvent("click");
      await fromTheTop(page);
      await fitsEveryWidth(page, app, ".guide");
      // The next screens of this window are without it.
      await setGuide(page, "done");
    },
  },
);

// Your codebase's agent (M13), approved 2026-12-30.
SCREENS.push(
  {
    name: "52-commit-and-push",
    scene: "commit-to",
    uses: ["source", "changes"],
    show: async (page) => {
      await view(page, "Source control");
      await page.getByRole("button", { name: /^All tasks/ }).click();
      await page.getByRole("menuitemcheckbox", { name: "Your checkout" }).click();
      const commit = page.getByRole("group", { name: "Commit your checkout" });
      await commit.getByRole("textbox", { name: "Commit message" }).fill("Fix the trial banner on small screens");
      await commit.getByRole("button", { name: /^TrialBanner\.tsx/ }).click();
      const diff = page.getByRole("region", { name: "Diff of src/TrialBanner.tsx" });
      await diff.getByRole("button", { name: "Split" }).click();
      await page.getByRole("menuitemcheckbox", { name: "Inline" }).click();
      await expect(diff.locator(".diff-editor")).toContainText("banner--wrap");
      await page.mouse.move(700, 20);
      await commit.getByRole("button", { name: /^Commit and push/ }).click();
      await expect(page.getByRole("menu", { name: "Commit and push" })).toContainText("Also push backend’s 2 commits");
    },
  },
  {
    name: "53-new-pull-request",
    scene: "release",
    uses: ["source", "chats"],
    changes: true, // it fetches
    show: async (page, { app }) => {
      await view(page, "Source control");
      await page.getByRole("button", { name: /^All tasks/ }).click();
      await page.getByRole("menuitemcheckbox", { name: "Your checkout" }).click();
      const commit = page.getByRole("group", { name: "Commit your checkout" });
      await commit.getByRole("textbox", { name: "Commit message" }).fill("Fix the trial banner on small screens");
      await commit.getByRole("button", { name: /^TrialBanner\.tsx/ }).click();
      const diff = page.getByRole("region", { name: "Diff of src/TrialBanner.tsx" });
      await diff.getByRole("button", { name: "Split" }).click();
      await page.getByRole("menuitemcheckbox", { name: "Inline" }).click();
      await expect(diff.locator(".diff-editor")).toContainText("banner--wrap");
      await page.getByRole("button", { name: "New pull request", exact: true }).first().click();
      const dialog = page.getByRole("dialog", { name: "New pull request" });
      await expect(dialog.getByRole("group", { name: "backend" })).toContainText("12 files");
      await dialog.getByRole("button", { name: "Draft with Lead" }).click();
      await expect(dialog.getByText("Drafted by Lead from the commits")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Open 2 pull requests" })).toBeEnabled();
      await fitsEveryWidth(page, app, ".new-pull");
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "54-move-work",
    scene: "move",
    uses: ["source", "graph", "move"],
    widths: true,
    show: async (page) => {
      await view(page, "Source control");
      await page.getByRole("button", { name: "History", exact: true }).click();
      const repos = page.getByRole("region", { name: "Repositories" });
      await repos.getByRole("button", { name: /^backend/ }).click();
      const commits = page.getByRole("list", { name: "Commits" }).getByRole("listitem");
      await expect(commits.filter({ hasText: "Test the export route" })).toContainText("CSV export route");
      // The commit is held over the release's row, and the menu opens meanwhile, as the design has both.
      await commits.filter({ hasText: "Add GET /invoices/export.csv" }).hover();
      await page.mouse.down();
      await page.mouse.move(1160, 211, { steps: 4 });
      await expect(page.getByText("Drop to cherry-pick onto release/2.5")).toBeVisible();
      const branches = page.getByRole("region", { name: "Branches" });
      await branches
        .locator('[data-branch="orch/invoice-export"]')
        .evaluate((branch) =>
          branch.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 344, clientY: 285 })),
        );
      const menu = page.getByRole("menu", { name: "Actions for orch/invoice-export" });
      await menu.getByRole("menuitem", { name: "Merge into…" }).dispatchEvent("click");
      await expect(page.getByRole("menu", { name: "Merge into…" })).toContainText("work branch");
    },
  },
  {
    name: "55-branch-flow",
    scene: "hands-on",
    uses: ["settings", "flow"],
    show: async (page) => {
      // The design's third repository, and develop in the two that work on it.
      const folder = (await page.evaluate(() => window.openfleet.folder.current()))!.path;
      const git = (repo: string, ...args: string[]) =>
        execFileSync("git", ["-c", "user.name=you", "-c", "user.email=you@example.com", ...args], {
          cwd: join(folder, repo),
        });
      mkdirSync(join(folder, "admin"));
      git("admin", "init", "-q", "-b", "main");
      git("admin", "commit", "-q", "--allow-empty", "-m", "Start");
      for (const repo of ["backend", "frontend"]) {
        git(repo, "branch", "-f", "develop", "main");
        await page.evaluate(
          ([path, repo]) =>
            window.openfleet.agentd.call("POST", path, { repo, work: "develop", release: "main" }),
          ["/api/projects/Ethera/branch-flow", repo] as const,
        );
      }
      await views(page).getByRole("button", { name: "Settings" }).click();
      const dialog = page.getByRole("dialog", { name: "Settings" });
      await dialog.getByRole("button", { name: "Branch flow", exact: true }).click();
      await expect(dialog.getByText("no develop: lands straight into main")).toBeVisible();
      await page.mouse.move(0, 0);
    },
    changes: true,
  },
  {
    name: "56-quick-action",
    scene: "quick-action",
    uses: ["chat", "chats"],
    show: async (page, { app }) => {
      await chat(page, "Open a PR from develop into main");
      const card = page.getByRole("region", { name: "Open 2 pull requests" });
      await expect(card).toContainText("9 commits · 15 files");
      await expect(card.getByRole("button", { name: "Open them" })).toBeEnabled();
      await fitsEveryWidth(page, app, ".quick-action");
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "57-diagram-plan",
    scene: "diagram-plan",
    uses: ["diagram", "chat", "chats"],
    show: async (page) => {
      await tab(page, INVOICES, /^Diagram$/);
      await drawn(page, "Planned");
      await expect(page.getByRole("button", { name: "Approve the plan" })).toBeVisible();
    },
  },
  {
    name: "58-diagram-what-changed",
    scene: "diagram-changed",
    uses: ["diagram", "chat", "chats"],
    show: async (page) => {
      // The chat has a pull request in the design.
      await tab(page, INVOICES, /^Pull request$/);
      await tab(page, INVOICES, /^Diagram$/);
      await drawn(page, "Changed");
    },
  },
  {
    name: "59-project-map",
    scene: "diagram-map",
    uses: ["diagram"],
    show: async (page) => {
      await view(page, "Map");
      const drawing = page.frameLocator("iframe.diagram-frame");
      const router = drawing.locator('.diagram-container > svg [role="button"][data-node-id="invoices"]');
      await expect(router).toBeVisible({ timeout: 30_000 });
      await page.getByRole("button", { name: "Find a part" }).click();
      await page.getByRole("menuitem", { name: /Invoices router/ }).click();
      await expect(router).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("complementary", { name: "Invoices router" })).toContainText("merged");
      await page.mouse.move(0, 0);
    },
  },
  {
    // Without the Code graph's card (#792).
    name: "60-capabilities",
    scene: "easy",
    uses: ["settings", "chat", "chats"],
    show: async (page) => {
      await tab(page, INVOICES, /^Chat$/);
      await views(page).getByRole("button", { name: "Settings" }).click();
      const dialog = page.getByRole("dialog", { name: "Settings" });
      await dialog.getByRole("button", { name: "Capabilities" }).click();
      // The demo has it installed already, so that nothing is downloaded.
      await dialog.getByRole("switch", { name: "Diagrams" }).click();
      await expect(dialog.getByText("Installed", { exact: true })).toBeVisible();
      await expect(dialog.getByText("found 22.11")).toBeVisible();
      await page.mouse.move(0, 0);
    },
    changes: true,
  },
);

/** A screen the app has nowhere to show yet, shot as the nearest screen it has: `near`'s
 *  scene and steps, marked missing with the issue that builds it. */
function nearest(name: string, near: string, uses: string[], issue: number): Screen {
  const like = SCREENS.find((screen) => screen.name === near);
  if (!like) throw new Error(`no screen ${near}`);
  return {
    name,
    scene: like.scene,
    uses,
    show: like.show,
    like: near,
    missing: `shot as ${near} until #${issue} builds it`,
    ...(like.changes ? { changes: true as const } : {}),
  };
}

// Beyond the code (M14), approved 2027-01-02.
SCREENS.push(
  nearest("61-connections-empty", "22-app-settings", ["settings"], 876),
  nearest("62-connections", "22-app-settings", ["settings"], 876),
  nearest("63-connection-detail", "22-app-settings", ["settings"], 876),
  {
    // The exact call can be opened (ADR 0043), and nothing is said of putting it back (#882).
    name: "64-outside-change",
    scene: "outside-change",
    uses: ["chat", "chats"],
    show: async (page, { app }) => {
      await chat(page, "Longer passwords and billing first");
      const card = page.getByRole("region", { name: "Change WorkOS" });
      await expect(card).toContainText("Now8 charactersAfter10 characters");
      await expect(card.getByRole("button", { name: "Change it" })).toBeEnabled();
      await fitsEveryWidth(page, app, ".outside-change");
      await page.mouse.move(0, 0);
    },
  },
  nearest("65-code-and-service", "41-chat-what-happened", ["chat", "chats"], 881),
  nearest("66-changes-outside", "22-app-settings", ["settings"], 882),
  {
    name: "67-issue-draft",
    scene: "issue-draft",
    uses: ["chat", "chats"],
    show: async (page, { app }) => {
      await chat(page, "Exports fail for big teams");
      const card = page.getByRole("region", { name: "New issue" });
      await expect(card.getByText("Done when")).toBeVisible();
      await expect(card.getByRole("button", { name: "File it", exact: true })).toBeEnabled();
      await fitsEveryWidth(page, app, ".issue-draft");
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "68-worktrees",
    scene: "setup",
    uses: ["settings", "setup"],
    show: async (page, { app }) => {
      await views(page).getByRole("button", { name: "Settings" }).click();
      const dialog = page.getByRole("dialog", { name: "Settings" });
      await dialog.getByRole("button", { name: "Worktrees" }).click();
      await expect(dialog.getByText("You chose this")).toBeVisible();
      await expect(dialog.getByText("Found in uv.lock.")).toBeVisible();
      await expect(dialog.getByText("12 values")).toBeVisible();
      await fitsEveryWidth(page, app, ".worktree-settings");
      await page.mouse.move(0, 0);
    },
  },
  {
    name: "69-worktree-setup",
    scene: "setup",
    uses: ["chat", "chats", "setup"],
    show: async (page, { app }) => {
      await chat(page, "Paid-on date for invoices");
      const card = page.getByRole("region", { name: "Setting up this chat’s copy" });
      await expect(card).toContainText("1 of 2 ready");
      await expect(page.getByRole("button", { name: "Use mine instead" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Yes, update it" })).toBeEnabled();
      await fitsEveryWidth(page, app, ".setup-card");
      await page.mouse.move(0, 0);
    },
  },
  nearest("70-checks-back", "41-chat-what-happened", ["chat", "chats"], 877),
  nearest("71-chats-talk", "42-chat-working-groups", ["chat", "chats"], 884),
  nearest("72-tried-in-app", "41-chat-what-happened", ["chat", "chats"], 885),
  nearest("73-map-services", "59-project-map", ["diagram"], 883),
);

/** The screens a change to these files (paths from the repo's root) can alter: every screen
 *  for a shared renderer file, none for a change outside the renderer. */
export function changedScreens(files: string[]): Screen[] {
  const renderer = "apps/desktop/src/renderer/";
  const folders = files
    .filter((file) => file.startsWith(renderer))
    .map((file) => file.slice(renderer.length).split("/")[0]);
  if (folders.some((folder) => SHARED.includes(folder))) return SCREENS;
  return SCREENS.filter((screen) => screen.uses.some((use) => folders.includes(use)));
}
