// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Composer } from "../src/renderer/session/Composer";

let call: ReturnType<typeof vi.fn>;
let sent: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  call = vi.fn(async () => ({}));
  sent = vi.fn();
  window.openfleet = {
    agentd: { call: call as unknown as typeof window.openfleet.agentd.call },
  } as unknown as typeof window.openfleet;
});

afterEach(cleanup);

function compose() {
  render(<Composer agentId="w-3f2a" agentName="tests" onSent={sent} />);
  return {
    box: screen.getByRole("textbox", { name: "Message to tests" }) as HTMLTextAreaElement,
    queue: screen.getByRole("button", { name: "Queue" }) as HTMLButtonElement,
    now: screen.getByRole("button", { name: "Send now" }) as HTMLButtonElement,
  };
}

describe("Composer", () => {
  it("can't send an empty message", async () => {
    const { box, queue, now } = compose();
    expect(queue.disabled && now.disabled).toBe(true);
    await userEvent.setup().type(box, "   ");
    expect(queue.disabled && now.disabled).toBe(true);
  });

  it("queues a message for the next turn", async () => {
    const { box, queue } = compose();
    const user = userEvent.setup();
    await user.type(box, "use the v2 API");
    await user.click(queue);
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/inbox", {
      message: "use the v2 API",
    });
    expect(box.value).toBe("");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends a message now, which starts a turn", async () => {
    const { box, now } = compose();
    const user = userEvent.setup();
    await user.type(box, "add a logout button");
    await user.click(now);
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/messages", {
      message: "add a logout button",
    });
    expect(box.value).toBe("");
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("sends now with Cmd or Ctrl and Enter; Enter alone is a new line", async () => {
    const { box } = compose();
    const user = userEvent.setup();
    await user.type(box, "one{Enter}two");
    expect(call).not.toHaveBeenCalled();
    await user.type(box, "{Control>}{Enter}{/Control}");
    expect(call).toHaveBeenCalledWith("POST", "/api/agents/w-3f2a/messages", {
      message: "one\ntwo",
    });
  });

  it("keeps the text and says why when agentd refuses", async () => {
    call.mockRejectedValueOnce(new Error("'message' is required"));
    const { box, queue } = compose();
    const user = userEvent.setup();
    await user.type(box, "hello");
    await user.click(queue);
    expect((await screen.findByRole("alert")).textContent).toBe("'message' is required");
    expect(box.value).toBe("hello");
    expect(sent).not.toHaveBeenCalled();
  });
});
