// The browser tools' MCP server (packages/browser-tools), served by the app on the loopback
// with a secret made at start (ADR 0005). The app hands the URL and the secret to the service it
// starts, which signs each Claude turn's entry for its agent; agents never get the secret. The
// same server takes the issue statuses that leads set and the issues they file (issueBridge.ts).

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { createHandler, type PageHost } from "@openfleet/browser-tools";

import {
  type AgentIssueAction,
  type AgentStatusChange,
  createActionHandler,
  createIssueHandler,
  ISSUE_ACTION_PATH,
  ISSUE_STATUS_PATH,
} from "./issueBridge";

/** The variables the service gets: where the server is, and the secret it signs with. */
export const BROWSER_URL_ENV = "OPENFLEET_BROWSER_URL";
export const BROWSER_SECRET_ENV = "OPENFLEET_BROWSER_SECRET";

export interface BrowserBridge {
  url: string;
  /** The variables to pass to the service. */
  env: Record<string, string>;
  close(): Promise<void>;
}

export async function startBridge(
  host: PageHost,
  setIssueStatus: AgentStatusChange,
  issueAction: AgentIssueAction,
  ownerSecret: string,
): Promise<BrowserBridge> {
  const secret = randomBytes(32).toString("hex");
  const browser = createHandler(host, secret);
  const issues = createIssueHandler(setIssueStatus, secret);
  const actions = createActionHandler(issueAction, secret, ownerSecret);
  const server = createServer((request, response) => {
    const handler =
      request.url === ISSUE_STATUS_PATH ? issues : request.url === ISSUE_ACTION_PATH ? actions : browser;
    handler(request, response);
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  return {
    url,
    env: { [BROWSER_URL_ENV]: url, [BROWSER_SECRET_ENV]: secret },
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections(); // a turn's client may keep its connection open
      }),
  };
}
