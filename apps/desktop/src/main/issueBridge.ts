// Where a lead's `set_issue_status` tool (services/agentd, issues.py) reaches the app: a POST on
// the loopback, on the browser tools' server (browserBridge.ts). The trackers and the sign-ins
// to them stay in the app; an agent gets a token that is good for this alone, and only for it.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { AGENT_HEADER, isLocal, readBody } from "@openfleet/browser-tools";

export const ISSUE_STATUS_PATH = "/issues/status";

/** What an agent asks for; `issue` is null for the one its chat works on. The answer, or a
 *  thrown error, is the agent's to read. */
export type AgentStatusChange = (
  agent: string,
  issue: string | null,
  status: string,
) => Promise<{ issue: string; status: string; note?: string }>;

/** The agent's token: the same as the service's (issues.py), and never a valid signature of the
 *  browser tools, whose message has two lines. The tests of both check one vector. */
export function issueToken(secret: string, agent: string): string {
  return createHmac("sha256", secret).update(`issues:${agent}`).digest("hex");
}

function callerOf(secret: string, request: IncomingMessage): string | null {
  const agent = request.headers[AGENT_HEADER];
  const bearer = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.authorization ?? "");
  if (typeof agent !== "string" || agent === "" || bearer === null) return null;
  const expected = Buffer.from(issueToken(secret, agent), "hex");
  return timingSafeEqual(expected, Buffer.from(bearer[1], "hex")) ? agent : null;
}

export function createIssueHandler(change: AgentStatusChange, secret: string) {
  async function reply(request: IncomingMessage): Promise<[number, unknown]> {
    if (!isLocal(request)) return [403, { error: "only local, non-browser clients" }];
    if (request.method !== "POST") return [405, { error: "POST only" }];
    const agent = callerOf(secret, request);
    if (agent === null) return [401, { error: "not signed for an agent" }];
    const body = await readBody(request);
    if (body === null) return [413, { error: "the request is too large" }];
    let asked: { issue?: unknown; status?: unknown } | null;
    try {
      asked = JSON.parse(body) as typeof asked;
    } catch {
      return [400, { error: "not JSON" }];
    }
    const { issue = null, status } = asked ?? {};
    if (typeof status !== "string" || (issue !== null && typeof issue !== "string")) {
      return [400, { error: "needs a status, and an issue or null" }];
    }
    try {
      return [200, await change(agent, issue, status)];
    } catch (error) {
      return [409, { error: error instanceof Error ? error.message : String(error) }];
    }
  }

  return (request: IncomingMessage, response: ServerResponse): void => {
    reply(request)
      .catch((): [number, unknown] => [500, { error: "the app failed" }])
      .then(([status, body]) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      });
  };
}
