import { describe, expect, it } from "vitest";

import { authenticate, sign } from "../src/auth";

const SECRET = "test-secret";
const CALLER = { agent: "fix-login-3f2a", worktree: "/tmp/my-app" };
// The same vector is in services/agentd's tests: the two signers must agree.
const VECTOR = "e498945f4ab6a0648c33645fe19616b9328c65b526a3e9e70e03c4d0641820fc";

const headers = (signature: string, worktree = CALLER.worktree) => ({
  "x-openfleet-agent": CALLER.agent,
  "x-openfleet-worktree": encodeURIComponent(worktree),
  authorization: `Bearer ${signature}`,
});

describe("sign", () => {
  it("signs the agent and its worktree", () => {
    expect(sign(SECRET, CALLER)).toBe(VECTOR);
  });
});

describe("authenticate", () => {
  it("names the caller of a right signature", () => {
    expect(authenticate(SECRET, headers(VECTOR))).toEqual(CALLER);
  });

  it("decodes the worktree", () => {
    const caller = { agent: CALLER.agent, worktree: "/tmp/my app/é" };
    expect(authenticate(SECRET, headers(sign(SECRET, caller), caller.worktree))).toEqual(caller);
  });

  it("refuses another secret's signature", () => {
    expect(authenticate("other", headers(VECTOR))).toBeNull();
  });

  it("refuses a signature for another worktree", () => {
    expect(authenticate(SECRET, headers(VECTOR, "/tmp/other"))).toBeNull();
  });

  it("refuses missing or malformed headers", () => {
    expect(authenticate(SECRET, {})).toBeNull();
    expect(authenticate(SECRET, { ...headers(VECTOR), authorization: VECTOR })).toBeNull();
    expect(authenticate(SECRET, { ...headers("abc") })).toBeNull();
    expect(authenticate(SECRET, { ...headers(VECTOR), "x-openfleet-worktree": "%E0" })).toBeNull();
    expect(authenticate(SECRET, { ...headers(VECTOR), "x-openfleet-agent": "" })).toBeNull();
  });
});
