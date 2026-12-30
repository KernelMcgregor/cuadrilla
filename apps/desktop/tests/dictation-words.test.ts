import { describe, expect, it } from "vitest";

import { placeAt, placeIn, say, textOf } from "../src/renderer/dictation/words";

const said = (text: string, start: number, end: number, words: string) =>
  textOf(say(placeAt(text, start, end), words));

describe("the place of the words", () => {
  it("is the cursor, with the spaces that are missing", () => {
    expect(said("", 0, 0, "fix the login")).toBe("fix the login");
    expect(said("Please", 6, 6, "fix it")).toBe("Please fix it");
    expect(said("Please\n", 7, 7, "fix it")).toBe("Please\nfix it");
    expect(said("Please today", 6, 6, "fix it")).toBe("Please fix it today");
    expect(said("Please.", 6, 6, "fix it")).toBe("Please fix it.");
    expect(said("today", 0, 0, "fix it")).toBe("fix it today");
  });

  it("takes the place of what was selected, once there are words", () => {
    expect(said("Please break it", 7, 12, "fix")).toBe("Please fix it");
  });

  it("moves with what is written around it afterwards, and gives up on words changed by hand", () => {
    const spoken = say(placeAt("Please today", 6, 6), "fix it");
    const after = placeIn("Please fix it today, thanks", spoken);
    expect(after && textOf(say(after, "fix it now"))).toBe("Please fix it now today, thanks");
    const before = placeIn("Hi. Please fix it today", spoken);
    expect(before && textOf(say(before, "fix it now"))).toBe("Hi. Please fix it now today");
    expect(placeIn("Please mend it today", spoken)).toBeNull();
  });
});
