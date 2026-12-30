// Where the words of a dictation go in its box: at the cursor, in place of what was selected, with
// a space on each side where one is missing.

/** The box as dictation leaves it: what was before the words, the words, and what was after. */
export interface Spoken {
  before: string;
  /** With their spaces. */
  words: string;
  after: string;
}

/** The place for the words of a dictation that starts with this selected. */
export const placeAt = (text: string, start: number, end: number): Spoken => ({
  before: text.slice(0, start),
  words: "",
  after: text.slice(end),
});

export function say({ before, after }: Spoken, said: string): Spoken {
  if (said === "") return { before, words: "", after };
  const lead = before === "" || /\s$/.test(before) ? "" : " ";
  const trail = after === "" || /^[\s.,;:!?)\]]/.test(after) ? "" : " ";
  return { before, words: `${lead}${said}${trail}`, after };
}

export const textOf = ({ before, words, after }: Spoken) => before + words + after;

/** The same place in a box edited since: before the words or after them, not both. Null when the
 *  words themselves were changed: what was written by hand stays. */
export function placeIn(text: string, { before, words, after }: Spoken): Spoken | null {
  if (text.startsWith(before + words)) {
    return { before, words, after: text.slice(before.length + words.length) };
  }
  if (text.endsWith(words + after)) {
    return { before: text.slice(0, text.length - words.length - after.length), words, after };
  }
  return null;
}
