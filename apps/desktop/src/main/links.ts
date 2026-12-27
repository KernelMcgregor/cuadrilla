// The addresses that text from outside (an issue, a comment, an agent's message) may lead to. The
// window's pages never load one themselves: a link opens in the user's browser.

/** Whether `url` is a full address to hand to the browser, or to the mail app. */
export function isOutsideLink(url: string): boolean {
  return ["http:", "https:", "mailto:"].includes(schemeOf(url) ?? "");
}

/** Whether `url` is an image's address the window may load. */
export function isImageAddress(url: string): boolean {
  return schemeOf(url) === "https:";
}

function schemeOf(url: string): string | null {
  try {
    return new URL(url).protocol;
  } catch {
    return null; // a path or a #heading, which leads nowhere from here
  }
}
