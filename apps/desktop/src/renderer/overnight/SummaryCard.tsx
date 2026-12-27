// The Inbox's card for overnight mode's morning summary: what finished, what it decided without
// you, and what still waits. Put away removes it (`/api/overnight/seen`).

import { useState, type ReactNode } from "react";

import { problem } from "../chats/api";
import { Dot } from "../design/Badge";
import { Button } from "../design/Button";
import { Markdown } from "../design/Markdown";
import { putAway, timeOfDay, type MorningSummary, type SummaryItem } from "./overnight";

const SHOWN = 5; // of each list; the rest is counted

function Items({
  title,
  items,
  line,
}: {
  title: string;
  items: SummaryItem[];
  line(item: SummaryItem): ReactNode;
}) {
  if (items.length === 0) return null;
  const more = items.length - SHOWN;
  return (
    <section aria-label={title}>
      <h4>
        {title}: {items.length}
      </h4>
      <ul>
        {items.slice(0, SHOWN).map((item, index) => (
          <li key={item.decision ?? item.chat ?? index}>{line(item)}</li>
        ))}
        {more > 0 && <li className="note">and {more} more</li>}
      </ul>
    </section>
  );
}

export function SummaryCard({ summary }: { summary: MorningSummary }) {
  const [error, setError] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const { finished, decided, waiting } = summary.summary;
  if (gone) return null;
  const empty = finished.length + decided.length + waiting.length === 0;
  return (
    <li className="inbox-card" data-kind="overnight" aria-label="Overnight summary">
      <Dot />
      <div className="card-head">
        <h3>Overnight</h3>
        <span className="note">
          {timeOfDay(summary.started_at)} to {timeOfDay(summary.ended_at)}
        </span>
      </div>
      {empty && <p className="body">Nothing ran while it was on.</p>}
      <Items title="Finished" items={finished} line={(item) => item.title ?? item.chat ?? ""} />
      <Items
        title="Decided without you"
        items={decided}
        line={(item) => (
          <Markdown text={`${item.question ?? ""} → ${item.answer ?? ""}`} inline />
        )}
      />
      <Items
        title="Waiting for you"
        items={waiting}
        line={(item) => <Markdown text={item.question ?? ""} inline />}
      />
      <div className="options">
        <Button
          onClick={() => {
            setError(null);
            putAway(summary.id).then(
              () => setGone(true),
              (failure) => setError(problem(failure)),
            );
          }}
        >
          Put away
        </Button>
      </div>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}
