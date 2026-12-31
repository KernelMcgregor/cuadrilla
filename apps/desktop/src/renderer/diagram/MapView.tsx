// The Map view: the project's map, as the descriptions in its .knowledge/map/ say it, a view of it at
// a time. Drawing the map, how old it is and what a picked part does come with #791 (docs/design/59).

import { useState } from "react";

import { Button } from "../design/Button";
import { Empty } from "../design/Empty";
import { List, ListRow } from "../design/List";
import { useLiveState } from "../tasks/useLiveState";
import { DiagramFrame } from "./DiagramFrame";
import { useDiagramActions } from "./DiagramActions";
import { countsOf, mapPath } from "./diagrams";
import { useDiagrams } from "./useDiagrams";

export function MapView({ onStartChat }: { onStartChat(): void }) {
  const { state } = useLiveState();
  const project = state?.projects[0];
  const { diagrams, error, again } = useDiagrams(
    project === undefined ? null : mapPath(project.name),
    project?.map ?? null,
  );
  const [picked, setPicked] = useState<string | null>(null);
  const shown = diagrams?.find(({ name }) => name === picked) ?? diagrams?.[0] ?? null;
  const ref =
    shown === null || project === undefined
      ? null
      : { kind: "map" as const, owner: project.name, name: shown.name };
  const actions = useDiagramActions(ref, shown?.title ?? "");
  const failed = actions.error ?? error;

  return (
    <div className="map-view">
      <aside className="usage-side" aria-label="Map views">
        <h2 id="view-map">Map</h2>
        {diagrams !== null && diagrams.length > 0 && (
          <List label="View">
            {diagrams.map(({ name, title }) => (
              <ListRow
                key={name}
                title={title}
                selected={name === shown?.name}
                onClick={() => setPicked(name)}
              />
            ))}
          </List>
        )}
      </aside>
      <section className="map-main" aria-label={shown?.title ?? "Map"}>
        {shown !== null && ref !== null ? (
          <>
            <header className="map-header">
              <h3>{shown.title}</h3>
              <p>{countsOf(shown)}</p>
              {actions.open}
              {actions.save}
            </header>
            {failed !== null && (
              <p className="error" role="alert">
                {failed}
              </p>
            )}
            <div className="diagram-canvas">
              <DiagramFrame of={ref} diagram={shown} />
            </div>
          </>
        ) : diagrams !== null ? (
          <Empty
            icon="map"
            action={
              <Button variant="primary" onClick={onStartChat}>
                New chat
              </Button>
            }
          >
            No map yet. With Diagrams on in Settings, ask a chat to describe the project in{" "}
            <code>.knowledge/map/</code>.
          </Empty>
        ) : error !== null ? (
          <Empty
            icon="map"
            failed
            action={
              <Button variant="primary" onClick={again}>
                Try again
              </Button>
            }
          >
            The map couldn&rsquo;t be read. {error}
          </Empty>
        ) : (
          <p className="placeholder">Reading the map…</p>
        )}
      </section>
    </div>
  );
}
