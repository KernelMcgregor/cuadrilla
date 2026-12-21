// Issue, PR and review text is written by people and bots outside the team, so it reaches agents
// marked as data, never as instructions (spec principle 11).

const TAG = "untrusted-data";

/** Wraps host text in an `<untrusted-data>` block that the text cannot close early. */
export function asUntrusted(source: string, text: string): string {
  const safeSource = source.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const safeText = text.replace(new RegExp(`</(${TAG})`, "gi"), "&lt;/$1");
  return `<${TAG} source="${safeSource}">\n${safeText}\n</${TAG}>`;
}
