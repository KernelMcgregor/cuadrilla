// The checks of the chat's work, where its progress shows: a card of the Progress panel, or in the
// card of the workflow's step at work (RunStrip).

import { Icon } from "../design/Icon";
import { CHECK_STATES, checkName, MARKS, type Checks } from "./checks";

export function CheckList({ checks: { attempt, tries, checks } }: { checks: Checks }) {
  return (
    <section className="checks" aria-label="Checks">
      <h4>
        Checks
        {tries > 1 && attempt > 1 && (
          <span>
            try {attempt} of {tries}
          </span>
        )}
      </h4>
      <ol className="checklist">
        {checks.map((check, n) => {
          const mark = MARKS[check.state] ?? "pending";
          const said = CHECK_STATES[check.state];
          return (
            <li key={n} data-state={mark}>
              <span className="mark">
                {mark === "done" && <Icon name="check" size="sm" />}
                {mark === "failed" && <Icon name="close" size="sm" />}
              </span>
              <span className="text">
                {check.name === "command" && check.state !== "unchecked" ? <code>{checkName(check)}</code> : checkName(check)}
                {said !== undefined && <span className="under">{said}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
