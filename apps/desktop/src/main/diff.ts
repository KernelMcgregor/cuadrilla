// A unified diff split into files and numbered lines, for the screens that draw one: the pull
// request's and the Changes tab's. It imports only types, so that the renderer can use it too.

import type { ReviewThread } from "@openfleet/forge";

export type FileStatus = "added" | "deleted" | "renamed" | "modified";

export interface DiffLine {
  kind: "hunk" | "context" | "add" | "del";
  text: string;
  oldLine?: number;
  newLine?: number;
  /** The review threads on this line. */
  threads?: ReviewThread[];
}

export interface DiffFile {
  path: string;
  /** The path before a rename. */
  oldPath?: string;
  status: FileStatus;
  binary: boolean;
  lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The files of a unified diff, as `git diff` and both hosts' adapters write it. */
export function splitDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const names = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      file = {
        path: names?.[2] ?? line.slice("diff --git ".length),
        status: "modified",
        binary: false,
        lines: [],
      };
      if (names && names[1] !== names[2]) {
        file.oldPath = names[1];
        file.status = "renamed";
      }
      files.push(file);
      inHunk = false;
      continue;
    }
    if (file === null) continue;
    const hunk = HUNK.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
      file.lines.push({ kind: "hunk", text: line });
    } else if (inHunk && line.startsWith("+")) {
      file.lines.push({ kind: "add", text: line.slice(1), newLine: newLine++ });
    } else if (inHunk && line.startsWith("-")) {
      file.lines.push({ kind: "del", text: line.slice(1), oldLine: oldLine++ });
    } else if (inHunk && (line.startsWith(" ") || line === "")) {
      file.lines.push({
        kind: "context",
        text: line.slice(1),
        oldLine: oldLine++,
        newLine: newLine++,
      });
    } else if (inHunk && line.startsWith("\\")) {
      continue; // "\ No newline at end of file"
    } else {
      headerLine(file, line);
    }
  }
  return files;
}

function headerLine(file: DiffFile, line: string): void {
  if (line.startsWith("new file mode")) file.status = "added";
  else if (line.startsWith("deleted file mode")) file.status = "deleted";
  else if (line === "--- /dev/null") file.status = "added";
  else if (line === "+++ /dev/null") file.status = "deleted";
  else if (line.startsWith("rename from ")) {
    file.oldPath = line.slice("rename from ".length);
    file.status = "renamed";
  } else if (line.startsWith("rename to ")) file.path = line.slice("rename to ".length);
  else if (line.startsWith("+++ b/")) file.path = line.slice("+++ b/".length);
  else if (line.startsWith("Binary files ") || line === "GIT binary patch") file.binary = true;
}
