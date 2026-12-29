// A structured answer as a card: how it went, the summary, the commits, the tests, and the rest as
// labelled fields (result.ts). Its JSON is behind Show raw, with its
// paths whole.

import { useContext, useState, type ReactNode } from "react";

import { Badge, Dot, type Tone } from "../design/Badge";
import { Button } from "../design/Button";
import { Icon, type IconName } from "../design/Icon";
import { Markdown } from "../design/Markdown";
import { ShortenContext } from "./paths";
import { isObject, itemOf, resultOf, type Commit, type Field } from "./result";

type Status = { text: string; tone?: Tone };

/** Fields that name things in the code. */
const CODE = new Set(["files", "file", "depends_on", "id"]);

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
      <ResultHead status={status}>
        <Button variant="link" aria-expanded={raw} onClick={() => setRaw(!raw)}>
          {raw ? "Hide raw" : "Show raw"}
        </Button>
      </ResultHead>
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
            <div className="result-tests">
              <dt>Tests</dt>
              <dd>
                <Tests text={tests} />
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

/** What a turn without a structured answer said at its end, as such a card. */
export function TextResult({ text, status }: { text: string; status: Status }) {
  const shorten = useContext(ShortenContext);
  return (
    <section className="result-card" aria-label="Result">
      <ResultHead status={status} />
      <Markdown text={text} shorten={shorten} />
    </section>
  );
}

const MARKS: Partial<Record<Tone, IconName>> = { passed: "check", failed: "close" };

/** How it went. A check mark or a cross says it too, for the two that end a job. */
function ResultHead({ status, children }: { status: Status | null; children?: ReactNode }) {
  const mark = status?.tone && MARKS[status.tone];
  return (
    <div className="result-head">
      {status === null ? (
        <strong>Result</strong>
      ) : (
        <>
          {mark ? (
            <span className="result-mark" data-tone={status.tone} aria-hidden>
              <Icon name={mark} />
            </span>
          ) : (
            <Dot tone={status.tone === "merged" ? undefined : status.tone} aria-hidden />
          )}
          <strong data-tone={status.tone}>{status.text}</strong>
          <span>result</span>
        </>
      )}
      {children}
    </div>
  );
}

/** The tests' line: how they ended, before its first " · ", in the colour that says it. */
function Tests({ text }: { text: string }) {
  const shorten = useContext(ShortenContext);
  const at = text.indexOf(" · ");
  const [ended, rest] = at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 3)];
  const failed = /\b[1-9]\d* fail|\bfail(ed|s|ure)?\b/i.test(ended) && !/\b0 fail/i.test(ended);
  const tone = failed ? "failed" : /\bpass/i.test(ended) ? "passed" : undefined;
  return (
    <>
      <span data-tone={tone}>
        <Markdown text={ended} inline shorten={shorten} />
      </span>
      {rest !== "" && (
        <>
          {" · "}
          <Markdown text={rest} inline shorten={shorten} />
        </>
      )}
    </>
  );
}

export function Commits({ commits, onCommit }: { commits: Commit[]; onCommit?(hash: string): void }) {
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
