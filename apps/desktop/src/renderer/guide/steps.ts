// The first chat's guide (docs/design/51-first-run-guide.png, #738): its steps, what each points
// at, and when it shows. How far you got is in the folder's layout (layout/model.ts), so it goes on
// where it was, and once done or skipped it never shows there again.

import type { Guided } from "../layout/model";

/** `**word**` is strong and `[word]` one the glossary explains (Guide.tsx). */
export interface GuideStep {
  title: string;
  /** What the button that leads to it says, after "Next: ". */
  next: string;
  text: string;
  aside: string;
  /** Where it points: the first of these that shows, else the Chat tab. */
  at: readonly string[];
}

export interface About {
  /** The chat has more than one agent, so its Team tab shows. */
  team: boolean;
  /** The folder has no Git: agents work on a copy, and nothing is merged. */
  noGit: boolean;
}

export function stepsFor({ team, noGit }: About): GuideStep[] {
  return [
    {
      title: "This is a chat",
      next: "what a chat is",
      text: "A chat is **one task**. You say what you want, agents do it, and they report back here. You can write to them at any time.",
      aside: "Start another chat for another task. Each works on its own, side by side.",
      at: [".chat-header h2"],
    },
    {
      title: "Who's working",
      next: "who's working",
      text: `The **Lead** reads your message, plans it and starts **workers**, each with a job in its name. ${
        team
          ? "Team shows what each one is for and what it did."
          : "Once there are some, a Team tab shows what each one is for and what it did."
      }`,
      aside: noGit
        ? "They work on a copy of your folder, so your own files stay as they are."
        : "They share the chat's own copy of the repo, called a [worktree], and each has its own files to edit.",
      at: ["#tab-team"],
    },
    {
      title: "Where the changes are",
      next: "where the changes are",
      text: "**Changes** lists every file the agents edited, with the lines they added and removed.",
      aside: noGit
        ? "Your folder has none of it until you choose [Apply to folder]."
        : "They are on a [branch] of the chat's own. Your files have none of it until you land the work.",
      at: ["#tab-changes"],
    },
    {
      title: "Test it",
      next: "how to test",
      text: "If the project is an app, **Preview** opens it with the chat's changes, so you can try them yourself. Nothing there yet? Start the app in **Terminal**.",
      aside: "Something is off? Write it in the chat, and the lead sees to it.",
      at: ["#tab-preview", "#tab-terminal"],
    },
    {
      title: "Land the work",
      next: "how to land the work",
      text: `When the agents finish, the chat is in [review] and starts with **What happened**, which has the next step as a button. ${
        noGit
          ? "If you like the result, **Apply to folder** puts it in your own files."
          : "If you like the result, **Land** at the top brings it into your main branch, with a **pull request** or without."
      }`,
      aside: "Then mark the chat done. You can still open it and write in it later.",
      at: noGit ? [".no-git"] : ["#tab-pr", "#tab-changes"],
    },
  ];
}

/** Whether the guide shows: over the folder's first chat, or where it was left. `chats`: how many
 *  the folder has, the archived ones too. */
export const guideShows = (guided: Guided, chats: number): guided is number =>
  guided !== "done" && (guided > 0 || chats === 1);
