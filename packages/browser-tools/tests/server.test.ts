import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import { sign, type Caller } from "../src/auth";
import { createHandler, PROTOCOL_VERSIONS, SERVER_NAME } from "../src/server";
import { TOOLS } from "../src/tools";
import { ALICE, FakeHost } from "./fakes";

const SECRET = "test-secret";
let server: Server | null = null;

afterEach(async () => {
  await new Promise((done) => server?.close(done) ?? done(null));
  server = null;
});

async function start(host = new FakeHost()): Promise<string> {
  server = createServer(createHandler(host, SECRET));
  await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/mcp`;
}

function signed(caller: Caller = ALICE): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-openfleet-agent": caller.agent,
    "x-openfleet-worktree": encodeURIComponent(caller.worktree),
    authorization: `Bearer ${sign(SECRET, caller)}`,
  };
}

async function rpc(url: string, message: unknown, headers = signed()) {
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(message) });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

describe("the MCP server", () => {
  it("initializes with the client's protocol version, or its newest", async () => {
    const url = await start();
    const known = await rpc(url, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude" } },
    });
    expect(known.status).toBe(200);
    expect(known.body.result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME },
    });
    const unknown = await rpc(url, {
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect(unknown.body.result.protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
  });

  it("accepts notifications with 202 and nothing else", async () => {
    const url = await start();
    const reply = await rpc(url, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(reply).toEqual({ status: 202, body: null });
  });

  it("lists the tools and calls one for the signed agent", async () => {
    const host = new FakeHost();
    const url = await start(host);
    const list = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(
      TOOLS.map((tool) => tool.name),
    );
    const call = await rpc(url, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "open_page", arguments: { url: "http://localhost:3000/" } },
    });
    expect(call.body).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: "Opened p1: http://localhost:3000/" }] },
    });
    expect(host.opened).toEqual([{ caller: ALICE, url: "http://localhost:3000/" }]);
  });

  it("answers JSON-RPC errors for unknown methods and tools, and bad JSON", async () => {
    const url = await start();
    const method = await rpc(url, { jsonrpc: "2.0", id: 1, method: "resources/list" });
    expect(method.body.error.code).toBe(-32601);
    const tool = await rpc(url, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "evaluate" },
    });
    expect(tool.body.error).toEqual({ code: -32602, message: "no tool evaluate" });
    const response = await fetch(url, { method: "POST", headers: signed(), body: "{" });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: number } }).error.code).toBe(-32700);
  });

  it("refuses unsigned and wrongly signed callers", async () => {
    const url = await start();
    const message = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const { authorization: _, ...unsigned } = signed();
    expect((await rpc(url, message, unsigned)).status).toBe(401);
    const forged = { ...signed(), "x-openfleet-agent": "add-search-9c1d" };
    expect((await rpc(url, message, forged)).status).toBe(401);
  });

  it("refuses browsers and other hosts", async () => {
    const url = await start();
    const message = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const fromPage = { ...signed(), origin: "http://localhost:3000" };
    expect((await rpc(url, message, fromPage)).status).toBe(403);
    // fetch sets Host itself: a rebound name needs a plain request.
    const status = await new Promise<number | undefined>((done, fail) => {
      const sent = request(
        url,
        { method: "POST", headers: { ...signed(), host: "evil.example.com" } },
        (response) => {
          response.resume();
          done(response.statusCode);
        },
      );
      sent.on("error", fail);
      sent.end(JSON.stringify(message));
    });
    expect(status).toBe(403);
  });

  it("answers 413 to a body over a megabyte", async () => {
    const url = await start();
    const response = await fetch(url, {
      method: "POST",
      headers: signed(),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", pad: "x".repeat(1 << 20) }),
    });
    expect(response.status).toBe(413);
  });

  it("has no event stream", async () => {
    const url = await start();
    const response = await fetch(url, { headers: signed() });
    expect(response.status).toBe(405);
  });
});
