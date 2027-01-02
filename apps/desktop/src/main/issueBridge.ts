// Where a lead's `set_issue_status` and `issue_action` tools (services/agentd, issues.py) reach the
// app: a POST on the loopback, on the browser tools' server (browserBridge.ts). The trackers and
// the sign-ins to them stay in the app; an agent gets a token that is good for these two alone, and
// only for it. What the owner confirmed on a card comes from the service itself, signed otherwise.

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { AGENT_HEADER, isLocal, readBody } from "@openfleet/browser-tools";

export const ISSUE_STATUS_PATH = "/issues/status";
export const ISSUE_ACTION_PATH = "/issues/action";

/** What an agent asks for; `issue` is null for the one its chat works on. The answer, or a
 *  thrown error, is the agent's to read. */
export type AgentStatusChange = (
  agent: string,
  issue: string | null,
  status: string,
) => Promise<{ issue: string; status: string; note?: string }>;

/** An action on issues (issueActions.ts). `confirmed`: the service asks, after the owner's OK; an
 *  agent's own request changes something only where the owner's settings let it. */
export type AgentIssueAction = (
  agent: string,
  asked: Record<string, unknown>,
  confirmed: boolean,
) => Promise<unknown>;

/** The agent's token: the same as the service's (issues.py), and never a valid signature of the
 *  browser tools, whose message has two lines. The tests of both check one vector. */
export function issueToken(secret: string, agent: string): string {
  return createHmac("sha256", secret).update(`issues:${agent}`).digest("hex");
}

/** What the service signs an action with that the owner confirmed. `secret`: the owner's
 *  (agentd.ts), since the browser tools' reaches the configuration of a Claude lead. */
export function confirmedToken(secret: string, agent: string): string {
  return createHmac("sha256", secret).update(`issues-confirmed:${agent}`).digest("hex");
}

interface Caller {
  agent: string;
  confirmed: boolean;
}

function callerOf(secret: string, owners: string | null, request: IncomingMessage): Caller | null {
  const agent = request.headers[AGENT_HEADER];
  const bearer = /^Bearer ([0-9a-f]{64})$/.exec(request.headers.authorization ?? "");
  if (typeof agent !== "string" || agent === "" || bearer === null) return null;
  const given = Buffer.from(bearer[1], "hex");
  const is = (token: string) => timingSafeEqual(Buffer.from(token, "hex"), given);
  if (owners !== null && is(confirmedToken(owners, agent))) return { agent, confirmed: true };
  return is(issueToken(secret, agent)) ? { agent, confirmed: false } : null;
}

type Reply = [status: number, body: unknown];

/** Checks who asks, reads the JSON body and answers with what `act` gives, or why it failed. */
function handler(
  secret: string,
  owners: string | null,
  act: (caller: Caller, asked: Record<string, unknown>) => Promise<Reply>,
) {
  async function reply(request: IncomingMessage): Promise<Reply> {
    if (!isLocal(request)) return [403, { error: "only local, non-browser clients" }];
    if (request.method !== "POST") return [405, { error: "POST only" }];
    const caller = callerOf(secret, owners, request);
    if (caller === null) return [401, { error: "not signed for an agent" }];
    const body = await readBody(request);
    if (body === null) return [413, { error: "the request is too large" }];
    let asked: unknown;
    try {
      asked = JSON.parse(body);
    } catch {
      return [400, { error: "not JSON" }];
    }
    if (typeof asked !== "object" || asked === null) return [400, { error: "not a JSON object" }];
    try {
      return await act(caller, asked as Record<string, unknown>);
    } catch (error) {
      return [409, { error: error instanceof Error ? error.message : String(error) }];
    }
  }

  return (request: IncomingMessage, response: ServerResponse): void => {
    reply(request)
      .catch((): Reply => [500, { error: "the app failed" }])
      .then(([status, body]) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      });
  };
}

export function createIssueHandler(change: AgentStatusChange, secret: string) {
  return handler(secret, null, async ({ agent }, { issue = null, status }) => {
    if (typeof status !== "string" || (issue !== null && typeof issue !== "string")) {
      return [400, { error: "needs a status, and an issue or null" }];
    }
    return [200, await change(agent, issue, status)];
  });
}

/** `owners`: the owner's secret, which signs what they confirmed. */
export function createActionHandler(act: AgentIssueAction, secret: string, owners: string) {
  return handler(secret, owners, async ({ agent, confirmed }, asked) => [200, await act(agent, asked, confirmed)]);
}
