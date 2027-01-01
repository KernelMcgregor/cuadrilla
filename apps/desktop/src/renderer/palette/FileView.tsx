// A file of the folder, to read: the File tab, or beside. It is read when it opens.

import { useEffect, useState } from "react";

import { isMarkdownFile, Markdown } from "../design/Markdown";

export function FileView({ path }: { path: string }) {
  const [read, setRead] = useState<{ text: string } | { error: string } | null>(null);

  useEffect(() => {
    let gone = false;
    setRead(null);
    window.openfleet.folder.readFile(path).then(
      (text) => !gone && setRead({ text }),
      (failure: unknown) =>
        !gone && setRead({ error: failure instanceof Error ? failure.message : String(failure) }),
    );
    return () => {
      gone = true;
    };
  }, [path]);

  if (read === null) return <p className="placeholder">Reading {path}…</p>;
  if ("error" in read) {
    return (
      <p className="error" role="alert">
        {read.error}
      </p>
    );
  }
  if (read.text === "") return <p className="placeholder">This file is empty.</p>;
  if (isMarkdownFile(path)) {
    return (
      <div className="file-text" role="document" aria-label={path} tabIndex={0}>
        <Markdown text={read.text} file />
      </div>
    );
  }
  return (
    <pre className="file-text" aria-label={path} tabIndex={0}>
      {read.text}
    </pre>
  );
}
