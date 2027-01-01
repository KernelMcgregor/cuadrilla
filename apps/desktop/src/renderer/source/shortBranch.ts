/** A chat's branch as a view shows it, without the `orch/` every one of them begins with. Give
 *  the full name where someone hovers it, and show it in full where git is told what to do. */
export const shortBranch = (name: string): string => name.replace(/^orch\/(?=.)/, "");
