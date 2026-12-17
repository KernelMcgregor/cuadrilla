import { describe, expect, it } from "vitest";

import { ForgeUnsupportedError } from "../src/index.js";

describe("ForgeUnsupportedError", () => {
  it("names the host and the feature it lacks", () => {
    const error = new ForgeUnsupportedError("gitlab", "requestReview with teams");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ForgeUnsupportedError");
    expect(error.forge).toBe("gitlab");
    expect(error.feature).toBe("requestReview with teams");
    expect(error.message).toBe("gitlab does not support requestReview with teams");
  });
});
