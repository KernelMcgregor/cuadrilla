import { describe, expect, it } from "vitest";

import {
  CONSOLE_LIMIT,
  NETWORK_LIMIT,
  TabLog,
  TEXT_LIMIT,
  type RequestDetails,
} from "../src/main/previewLog";

const request = (id: number, more: Partial<RequestDetails> = {}): RequestDetails => ({
  id,
  method: "GET",
  url: `http://localhost:3000/api/${id}`,
  type: "xhr",
  timestamp: 1_000,
  ...more,
});

describe("TabLog", () => {
  it("keeps console messages with their level, source and line", () => {
    const log = new TabLog();
    log.console({ level: "info", message: "ready", source: "http://localhost:3000/app.js", line: 12 });
    log.console({ level: "error", message: "boom", source: "", line: 0 });
    expect(log.snapshot().console).toEqual([
      { level: "info", message: "ready", source: "http://localhost:3000/app.js", line: 12 },
      { level: "error", message: "boom", source: "", line: 0 },
    ]);
  });

  it("follows a request from its start to its status and time", () => {
    const log = new TabLog();
    log.requestStarted(request(7, { method: "POST", timestamp: 1_000 }));
    expect(log.snapshot().network).toEqual([
      {
        id: 7,
        method: "POST",
        url: "http://localhost:3000/api/7",
        type: "xhr",
        status: null,
        time: null,
        error: null,
      },
    ]);
    log.requestEnded({ ...request(7, { method: "POST", timestamp: 1_042.4 }), status: 201 });
    expect(log.snapshot().network).toEqual([
      {
        id: 7,
        method: "POST",
        url: "http://localhost:3000/api/7",
        type: "xhr",
        status: 201,
        time: 42,
        error: null,
      },
    ]);
  });

  it("shows each hop of a redirect, which keeps the request's id, as a row of its own", () => {
    const log = new TabLog();
    log.requestStarted(request(4, { timestamp: 1_000 }));
    log.requestEnded({ ...request(4, { timestamp: 1_002 }), status: 302 });
    log.requestStarted(request(4, { url: "http://localhost:3000/login", timestamp: 1_003 }));
    log.requestEnded({ ...request(4, { url: "http://localhost:3000/login", timestamp: 1_010 }), status: 200 });
    expect(log.snapshot().network.map(({ url, status, time }) => [url, status, time])).toEqual([
      ["http://localhost:3000/api/4", 302, 2],
      ["http://localhost:3000/login", 200, 7],
    ]);
  });

  it("records a failed request's error", () => {
    const log = new TabLog();
    log.requestStarted(request(3));
    log.requestEnded({ ...request(3, { timestamp: 1_010 }), error: "net::ERR_CONNECTION_REFUSED" });
    expect(log.snapshot().network[0]).toMatchObject({
      status: null,
      time: 10,
      error: "net::ERR_CONNECTION_REFUSED",
    });
  });

  it("keeps a request it saw only end, without a time", () => {
    const log = new TabLog();
    log.requestEnded({ ...request(9), status: 304 });
    expect(log.snapshot().network).toEqual([
      expect.objectContaining({ id: 9, status: 304, time: null }),
    ]);
  });

  it("keeps the newest console messages and requests, up to their limits", () => {
    const log = new TabLog();
    for (let n = 0; n < CONSOLE_LIMIT + 5; n++) {
      log.console({ level: "info", message: `m${n}`, source: "", line: 0 });
    }
    for (let n = 0; n < NETWORK_LIMIT + 5; n++) log.requestStarted(request(n));
    const { console, network } = log.snapshot();
    expect(console).toHaveLength(CONSOLE_LIMIT);
    expect(console[0].message).toBe("m5");
    expect(console.at(-1)?.message).toBe(`m${CONSOLE_LIMIT + 4}`);
    expect(network).toHaveLength(NETWORK_LIMIT);
    expect(network[0].id).toBe(5);
  });

  it("forgets a request that was dropped, so its end is a new entry", () => {
    const log = new TabLog();
    for (let n = 0; n < NETWORK_LIMIT + 1; n++) log.requestStarted(request(n));
    log.requestEnded({ ...request(0, { timestamp: 1_005 }), status: 200 });
    const { network } = log.snapshot();
    expect(network).toHaveLength(NETWORK_LIMIT);
    expect(network.at(-1)).toMatchObject({ id: 0, status: 200, time: null });
    expect(network.filter((entry) => entry.id === 0)).toHaveLength(1);
  });

  it("cuts a long message or URL", () => {
    const log = new TabLog();
    const long = "x".repeat(TEXT_LIMIT + 100);
    log.console({ level: "info", message: long, source: long, line: 1 });
    log.requestStarted(request(1, { url: `http://localhost/${long}` }));
    const { console, network } = log.snapshot();
    expect(console[0].message).toHaveLength(TEXT_LIMIT + 1);
    expect(console[0].message.endsWith("…")).toBe(true);
    expect(console[0].source).toHaveLength(TEXT_LIMIT + 1);
    expect(network[0].url).toHaveLength(TEXT_LIMIT + 1);
  });

  it("gives copies, and empties on clear", () => {
    const log = new TabLog();
    log.console({ level: "info", message: "a", source: "", line: 0 });
    log.requestStarted(request(1));
    const before = log.snapshot();
    log.requestEnded({ ...request(1), status: 200 });
    expect(before.network[0].status).toBeNull();
    log.clear();
    expect(log.snapshot()).toEqual({ console: [], network: [] });
    // A request that started before the clear isn't brought back by its end.
    log.requestEnded({ ...request(1), status: 200 });
    expect(log.snapshot().network).toEqual([expect.objectContaining({ id: 1, time: null })]);
  });
});
