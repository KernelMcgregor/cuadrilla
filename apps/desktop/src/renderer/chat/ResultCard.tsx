// A structured answer as a card: how it went, the summary, the commits, the tests, and the rest as
// labelled fields (result.ts). Its JSON is behind Show raw, with its
// paths whole.

import { useContext, useState } from "react";

import { Badge } from "../design/Badge";
import { Button } from "../design/Button";
import { Markdown } from "../design/Markdown";
import { ShortenContext } from "./paths";
import { isObject, itemOf, resultOf, type Commit, type Field } from "./result";

/** Fields that name things in the code. */
const CODE = new Set(["branch", "files", "file", "depends_on", "id"]);

/** A hash that Git could know, which the graph can be asked for. */
const isHash = (hash: string) => /^[0-9a-f]{7,64}$/i.test(hash);

export function ResultCard({
  data,
  onCommit,
}: {
  data: unknown;
  /** Shows a commit in the graph; none in a folder without Git. */
  onCommit?(hash: string): void;
}) {
  const shorten = useContext(ShortenContext);
  const [raw, setRaw] = useState(false);
  const { status, summary, commits, tests, fields } = resultOf(data);
  return (
    <section className="result-card" aria-label="Result">
      <div className="result-head">
        <strong>Result</strong>
        {status !== null && <Badge tone={status.tone}>{status.text}</Badge>}
        <Button variant="link" aria-expanded={raw} onClick={() => setRaw(!raw)}>
          {raw ? "Hide raw" : "Show raw"}
        </Button>
      </div>
      {summary !== null && <Markdown text={summary} shorten={shorten} />}
      {(commits.length > 0 || tests !== null || fields.length > 0) && (
        <dl>
          {commits.length > 0 && (
            <div>
              <dt>Commits</dt>
              <dd>
                <Commits commits={commits} onCommit={onCommit} />
              </dd>
            </div>
          )}
          {tests !== null && (
            <div>
              <dt>Tests</dt>
              <dd>
                <Markdown text={tests} inline shorten={shorten} />
              </dd>
            </div>
          )}
          <Fields fields={fields} />
        </dl>
      )}
      {raw && (
        <pre className="output" aria-label="Raw result" tabIndex={0}>
          {JSON.stringify(data, null, 2)}
        </pre>
      )}
    </section>
  );
}

function Commits({ commits, onCommit }: { commits: Commit[]; onCommit?(hash: string): void }) {
  const shorten = useContext(ShortenContext);
  return (
    <ul className="result-commits">
      {commits.map(({ hash, subject }, n) => {
        const said = (
          <>
            <code>{isHash(hash) ? hash.slice(0, 7) : hash}</code>{" "}
            <span>{shorten(subject)}</span>
          </>
        );
        return (
          <li key={n}>
            {onCommit && isHash(hash) ? (
              <button type="button" title="Show in the graph" onClick={() => onCommit(hash)}>
                {said}
              </button>
            ) : (
              said
            )}
          </li>
        );
      })}
    </ul>
  );
}

const Fields = ({ fields }: { fields: Field[] }) =>
  fields.map(({ key, label, value }) => (
    <div key={key}>
      <dt>{label}</dt>
      <dd>
        <Value value={value} code={CODE.has(key)} />
      </dd>
    </div>
  ));

function Value({ value, code }: { value: unknown; code: boolean }) {
  const shorten = useContext(ShortenContext);
  if (Array.isArray(value)) {
    return (
      <ul data-code={code}>
        {value.map((each, n) => (
          <li key={n}>
            <Value value={each} code={code} />
          </li>
        ))}
      </ul>
    );
  }
  if (isObject(value)) return <ItemOf data={value} />;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value !== "string") return String(value ?? "");
  return code ? <code>{shorten(value)}</code> : <Markdown text={value} inline shorten={shorten} />;
}

function ItemOf({ data }: { data: Record<string, unknown> }) {
  const shorten = useContext(ShortenContext);
  const { title, severity, place, fields } = itemOf(data);
  const headed = title !== null || severity !== null || place !== null;
  return (
    <div className="result-item">
      {headed && (
        <p>
          {severity !== null && <Badge tone={severity.tone}>{severity.text}</Badge>}
          {title !== null && (
            <strong>
              <Markdown text={title} inline shorten={shorten} />
            </strong>
          )}
          {place !== null && <code>{shorten(place)}</code>}
        </p>
      )}
      {fields.length > 0 && (
        <dl>
          <Fields fields={fields} />
        </dl>
      )}
    </div>
  );
}
