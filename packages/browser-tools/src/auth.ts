// Who is calling: agentd signs each turn's MCP entry for its agent and worktree with the secret
// the desktop app gave it, and the server checks the signature. Agents never see the secret.

import { createHmac, timingSafeEqual } from "node:crypto";

export const AGENT_HEADER = "x-openfleet-agent";
/** The worktree's absolute path, URI-encoded: a header holds ASCII only. */
export const WORKTREE_HEADER = "x-openfleet-worktree";

/** The agent a call comes from, and the worktree whose session its pages use. */
export interface Caller {
  agent: string;
  worktree: string;
}

/** The hex HMAC-SHA256 of `agent + "\n" + worktree` under `secret`. agentd computes the same
 *  (services/agentd), so the two must stay in step: the tests of both check one vector. */
export function sign(secret: string, caller: Caller): string {
  return createHmac("sha256", secret).update(`${caller.agent}\n${caller.worktree}`).digest("hex");
}

type Headers = Record<string, string | string[] | undefined>;

function header(headers: Headers, name: string): string | null {
  const value = headers[name];
  return typeof value === "string" && value !== "" ? value : null;
}

/** The caller the headers name, if their signature is right; null otherwise. */
export function authenticate(secret: string, headers: Headers): Caller | null {
  const agent = header(headers, AGENT_HEADER);
  const encoded = header(headers, WORKTREE_HEADER);
  const bearer = /^Bearer ([0-9a-f]{64})$/.exec(header(headers, "authorization") ?? "");
  if (agent === null || encoded === null || bearer === null) return null;
  let worktree: string;
  try {
    worktree = decodeURIComponent(encoded);
  } catch {
    return null;
  }
  const caller = { agent, worktree };
  const expected = Buffer.from(sign(secret, caller), "hex");
  return timingSafeEqual(expected, Buffer.from(bearer[1], "hex")) ? caller : null;
}
