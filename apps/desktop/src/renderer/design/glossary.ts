// The app's own words, each explained once, in words a beginner knows: the one list behind every
// tooltip (Term.tsx) and the first chat's guide (guide/).

export const GLOSSARY = {
  lead: "The agent you talk to. It plans the task, gives parts of it to workers and checks the result.",
  worker: "An agent the lead starts to do one part of the task.",
  worktree:
    "A separate copy of the repository's files, in a folder of its own. Agents edit there, so your own files stay as they are until you land the work.",
  branch:
    "A line of commits with a name, in Git. A chat's work stays on a branch of its own until it is merged.",
  review:
    "The agents are finished and it is your turn: look at the changes, test them, then land the work or ask for more.",
  "apply to folder": "Writes the chat's changes from the agents' copy into your own folder.",
  profile:
    "How much agents do without asking you: when they stop for your OK, and what must pass before they are done.",
} as const;

export type Word = keyof typeof GLOSSARY;

/** The word as the list has it, whatever its capitals; null for one it doesn't explain. */
export function wordOf(text: string): Word | null {
  const word = text.trim().toLowerCase();
  return Object.hasOwn(GLOSSARY, word) ? (word as Word) : null;
}
