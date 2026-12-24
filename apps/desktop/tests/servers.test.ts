import { describe, expect, it } from "vitest";

import type { OpenChat } from "../src/renderer/chats/open";
import { serverName, serverOf } from "../src/renderer/chats/servers";
import { agent } from "./fixtures/live";

const server = {
  chat: "lead-1a2b",
  project: "my-app",
  port: 20000,
  url: "http://localhost:20000",
  name: "node",
  pid: 7,
  started_by: "w-3f2a" as string | null,
  since: null,
};
const chat = {
  team: [agent("lead-1a2b"), agent("w-3f2a", { name: "renderer" })],
  servers: [server],
} as unknown as OpenChat;

describe("a chat's servers", () => {
  it("says whose a server is", () => {
    expect(serverName(chat, server)).toBe("renderer's dev server");
    expect(serverName(chat, { ...server, started_by: "user" })).toBe("Your dev server");
    expect(serverName(chat, { ...server, started_by: null })).toBe("A dev server");
  });

  it("finds the one a page is of, on this machine only", () => {
    expect(serverOf(chat, "http://localhost:20000/scores")).toBe(server);
    expect(serverOf(chat, "http://127.0.0.1:20000/")).toBe(server);
    expect(serverOf(chat, "http://localhost:3000/")).toBeNull();
    expect(serverOf(chat, "https://example.com:20000/")).toBeNull();
    expect(serverOf(chat, "about:blank")).toBeNull();
  });
});
