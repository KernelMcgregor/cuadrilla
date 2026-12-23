import { EventEmitter } from "node:events";

import type { IpcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatPush } from "../src/main/agentd";
import { serveChatWatches } from "../src/main/chatWatches";

class Page extends EventEmitter {
  gone = false;
  readonly send = vi.fn();
  constructor(readonly id: number) {
    super();
  }
  isDestroyed(): boolean {
    return this.gone;
  }
}

const PUSH: ChatPush = { event: "record", data: { chat_id: "lead-1a2b", entries: [] } };

let ipc: EventEmitter;
let follows: { chatId: string; push: (push: ChatPush) => void; stopped: boolean }[];
const watch = (page: Page, id: unknown, chatId: unknown) =>
  ipc.emit("agentd:watch-chat", { sender: page }, id, chatId);

beforeEach(() => {
  ipc = new EventEmitter();
  follows = [];
  serveChatWatches(ipc as unknown as Pick<IpcMain, "on">, (chatId, push) => {
    if (chatId.includes("/")) throw new Error("not a chat id");
    const follow = { chatId, push, stopped: false };
    follows.push(follow);
    return () => void (follow.stopped = true);
  });
});

const stopped = () => follows.map((each) => each.stopped);

describe("serveChatWatches", () => {
  it("sends each watch its pushes, and ends one without the others", () => {
    const [one, two] = [new Page(1), new Page(2)];
    watch(one, 1, "lead-1a2b");
    watch(one, 2, "lead-1a2b");
    watch(two, 1, "docs-9c9c");
    follows[1].push(PUSH);
    expect(one.send.mock.calls).toEqual([["agentd:chat", 2, PUSH]]);
    expect(two.send).not.toHaveBeenCalled();

    ipc.emit("agentd:unwatch-chat", { sender: one }, 1);
    ipc.emit("agentd:unwatch-chat", { sender: one }, 9);
    expect(stopped()).toEqual([true, false, false]);
  });

  it("ends a page's watches when it reloads or closes", () => {
    const [one, two] = [new Page(1), new Page(2)];
    watch(one, 1, "lead-1a2b");
    watch(two, 1, "lead-1a2b");
    one.emit("did-navigate");
    expect(stopped()).toEqual([true, false]);

    watch(one, 1, "lead-1a2b"); // the page after the reload
    one.gone = true;
    one.emit("destroyed");
    expect(stopped()).toEqual([true, false, true]);
    follows[2].push(PUSH); // one still on its way
    expect(one.send).not.toHaveBeenCalled();
  });

  it("ignores what is no watch of a chat", () => {
    const page = new Page(1);
    watch(page, "1", "lead-1a2b");
    watch(page, 1, 7);
    watch(page, 1, "../state");
    expect(follows).toEqual([]);
  });
});
