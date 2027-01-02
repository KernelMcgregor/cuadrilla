// A plan under review: agentd's view of a plan decision (`plans.view` in
// services/agentd/src/agentd/plans.py), its Markdown cut into lines that each take a comment,
// and the answers the review sends (`plans.prepare`).

export interface PlanVersion {
  n: number;
  path: string;
  heading: string | null;
  text: string;
}

export interface PlanView {
  decision_id: number;
  agent_id: string;
  path: string;
  /** The version the decision is about; null when its file is not among the numbered ones. */
  n: number | null;
  heading: string | null;
  /** As it is now, with the owner's saved edits. */
  text: string;
  /** The copy as the agent submitted it. */
  submitted: string | null;
  /** Only an open decision's plan takes edits and an answer. */
  editable: boolean;
  versions: PlanVersion[];
}

export const APPROVE = "Approve";
export const APPROVE_EDITED = "Approve with my edits";
export const KEEP_PLANNING = "Keep planning";

export function asPlanView(raw: unknown): PlanView | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Partial<PlanView>;
  if (typeof body.decision_id !== "number" || typeof body.text !== "string") return null;
  return {
    decision_id: body.decision_id,
    agent_id: String(body.agent_id ?? ""),
    path: String(body.path ?? ""),
    n: typeof body.n === "number" ? body.n : null,
    heading: typeof body.heading === "string" ? body.heading : null,
    text: body.text,
    submitted: typeof body.submitted === "string" ? body.submitted : null,
    editable: body.editable === true,
    versions: Array.isArray(body.versions) ? body.versions : [],
  };
}

export function planPath(id: number): string {
  if (!Number.isInteger(id) || id < 0) throw new Error(`not a decision: ${id}`);
  return `/api/decisions/${id}/plan`;
}

export function titleOf(heading: string | null, n: number | null): string {
  return heading ?? (n === null ? "Plan" : `Plan ${n}`);
}

export type LineKind = "heading" | "bullet" | "numbered" | "code" | "fence" | "text" | "blank";

export interface PlanLine {
  /** Its index among the plan's lines, from 0. */
  at: number;
  /** The line as written: what a comment quotes. */
  raw: string;
  kind: LineKind;
  /** A heading's level (1 for `#`). */
  level: number;
  /** What it shows, without the Markdown marker. */
  content: string;
}

/** The plan's lines, each with how it shows; a fenced block's lines are code. */
export function planLines(text: string): PlanLine[] {
  let fenced = false;
  return text.split("\n").map((raw, at) => {
    const line = (kind: LineKind, content: string, level = 0): PlanLine => ({
      at,
      raw,
      kind,
      level,
      content,
    });
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      return line("fence", raw.trim());
    }
    if (fenced) return line("code", raw);
    if (raw.trim() === "") return line("blank", "");
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
    if (heading) return line("heading", heading[2], heading[1].length);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(raw);
    if (bullet) return line("bullet", bullet[1]);
    const numbered = /^\s*(\d+[.)]\s+.*)$/.exec(raw);
    if (numbered) return line("numbered", numbered[1]);
    return line("text", raw.trim());
  });
}

/** What the review draws as one: the lines of a paragraph, a table or a quote together, any other
 *  line on its own. A fence is not drawn: the lines in it show as code. */
export interface PlanBlock extends PlanLine {
  /** Its lines, one under the other, as Markdown. */
  text: string;
  /** A step of a numbered list; null for anything else. */
  step: PlanStep | null;
}

export interface PlanStep {
  number: string;
  text: string;
  /** Who does it, as the plan names them; null when it doesn't. */
  who: string | null;
  /** How long it says it takes: `10 min`. */
  time: string | null;
}

const TIME = /\s*\((~?\d+(?:[.,]\d+)?(?:-\d+)? ?(?:m|min|mins|minutes?|h|hours?))\)\.?$/i;
const WHO = /^([a-z][\w-]{0,30}):\s+(?=\S)/;

/** `1. core: Add a MoveDetector (10 min)`, taken apart. A word before a colon is an agent's name
 *  when the plan times the step or `team` has it: otherwise it may be any word. */
export function planStep(content: string, team: ReadonlySet<string>): PlanStep {
  const [, number, rest] = /^(\d+)[.)]\s+(.*)$/.exec(content) ?? ["", "", content];
  const time = TIME.exec(rest)?.[1] ?? null;
  const timed = rest.replace(TIME, "");
  const who = WHO.exec(timed)?.[1] ?? null;
  const named = who !== null && (time !== null || team.has(who));
  return { number, time, who: named ? who : null, text: named ? timed.replace(WHO, "") : timed };
}

/** The plan's lines as blocks. A comment on one of several lines quotes its first. */
export function planBlocks(lines: readonly PlanLine[], team: ReadonlySet<string>): PlanBlock[] {
  const blocks: PlanBlock[] = [];
  lines.forEach((line, index) => {
    const last = blocks.at(-1);
    // A line that goes on: hard-wrapped text, also of a list's item, which it is indented under.
    const goesOn =
      line.kind === "text" &&
      last !== undefined &&
      lines[index - 1]?.kind !== "blank" &&
      (last.kind === "text" ||
        ((last.kind === "bullet" || last.kind === "numbered") && /^\s/.test(line.raw)));
    if (goesOn) {
      last.content += ` ${line.content}`;
      last.text += `\n${line.content}`;
      if (last.kind === "numbered") last.step = planStep(last.content, team);
      return;
    }
    if (line.kind === "blank" || line.kind === "fence") return;
    blocks.push({
      ...line,
      text: line.content,
      step: line.kind === "numbered" ? planStep(line.content, team) : null,
    });
  });
  return blocks;
}

/** Whether a line takes a comment: agentd matches a comment's quote to a non-blank line. */
export function commentable(line: PlanLine): boolean {
  return line.raw.trim() !== "";
}

/** The Keep planning answer: each comment after the line it is about, quoted as `> line`. A
 *  comment's own lines never start with `>`, which would read as another quote. */
export function keepPlanningAnswer(lines: PlanLine[], comments: Map<number, string>): string {
  const parts: string[] = [];
  for (const line of lines) {
    const comment = comments.get(line.at)?.trim();
    if (!comment || !commentable(line)) continue;
    const body = comment
      .split("\n")
      .map((each) => (each.startsWith(">") ? ` ${each}` : each))
      .join("\n");
    parts.push(`> ${line.raw.trim()}\n${body}`);
  }
  if (parts.length === 0) throw new Error("Comment on a line first.");
  return `${KEEP_PLANNING}\n${parts.join("\n")}`;
}
