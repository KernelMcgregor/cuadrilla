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
