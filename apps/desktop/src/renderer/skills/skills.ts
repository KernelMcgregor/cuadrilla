// A project's skill registry as agentd's `/api/skills` gives it
// (services/agentd/src/agentd/core/skill_list.py, each entry a `skills.Skill`), with each
// skill's usage in the project.

export interface SkillSource {
  kind: string; // repo, user or vendored
  set?: string;
  upstream?: string | null;
  commit?: string | null;
}

export interface SkillRow {
  name: string;
  description: string;
  tags: string[];
  /** The file globs it applies to. */
  paths: string[];
  /** An estimate of its body's size. */
  tokens: number;
  /** Its SKILL.md, relative to the project, or `~/…` under the user's folder. */
  file: string;
  source: SkillSource;
  trust: string; // yours, reviewed or unreviewed
  /** Frontmatter keys outside the Agent Skills format. */
  claude_only: string[];
  /** Agents of the project it was routed to, and times its agents invoked it. */
  usage: { routed: number; invoked: number };
}

export interface SkillProblem {
  file: string;
  reason: string;
}

export interface SkillList {
  project: string;
  skills: SkillRow[];
  problems: SkillProblem[];
}

export const TRUSTS = ["yours", "reviewed", "unreviewed"] as const;

/** The heading a skill is listed under: its source, and a vendored one's set. */
export function groupOf(skill: SkillRow): string {
  if (skill.source.kind === "vendored") return `Vendored: ${skill.source.set ?? "?"}`;
  return skill.source.kind.charAt(0).toUpperCase() + skill.source.kind.slice(1);
}

/** The listing from a reply, or null for anything without a list of skills. */
export function asSkillList(raw: unknown): SkillList | null {
  if (typeof raw !== "object" || raw === null) return null;
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.skills)) return null;
  return {
    project: typeof body.project === "string" ? body.project : "",
    skills: body.skills as SkillRow[],
    problems: Array.isArray(body.problems) ? (body.problems as SkillProblem[]) : [],
  };
}
