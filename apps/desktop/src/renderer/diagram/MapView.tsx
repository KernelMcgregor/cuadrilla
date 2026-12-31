// The Map view (docs/design/ 59): the project's map, a view of it at a time, how far the code has
// moved on since it was drawn, and the picked part: its file, what calls it and what it calls, and
// the chats that changed it. A chat draws the map (core/project_map.py of agentd).

import { useState } from "react";

import { problem } from "../chats/api";
import { stateOf } from "../chats/list";
import { Button, IconButton } from "../design/Button";
import { Empty } from "../design/Empty";
import { Icon, type IconName } from "../design/Icon";
import { List, ListRow } from "../design/List";
import { Menu } from "../design/Menu";
import type { Target } from "../palette/search";
import { useLiveState } from "../tasks/useLiveState";
import { DiagramFrame } from "./DiagramFrame";
import { useDiagramActions } from "./DiagramActions";
import {
  behindOf,
  countsOf,
  type Diagram,
  type DiagramPart,
  mapPath,
  type MapRepo,
  type Neighbour,
  neighboursOf,
  type ProjectMap,
  readAt,
  type Tone,
  tonesOf,
} from "./diagrams";
import { useMap } from "./useDiagrams";

const KIND_ICONS: Record<string, IconName> = {
  frontend: "file",
  backend: "code",
  database: "data",
  external: "outside",
  cloud: "outside",
};

const NO_TONES: ReadonlyMap<string, Tone> = new Map();

export interface MapActions {
  /** Opens New chat, its message begun with `text`. */
  onAsk(text: string): void;
  onOpen(target: Target): void;
  /** Opens Settings where Diagrams is turned on. */
  onOpenSettings(): void;
}

export function MapView({ onAsk, onOpen, onOpenSettings }: MapActions) {
  const { state, starts } = useLiveState();
  const project = state?.projects[0];
  const [drawer, setDrawer] = useState<string | null>(null);
  const turn = project?.agents.find(({ id }) => id === drawer)?.status ?? "";
  const { map, error, again } = useMap(
    project === undefined ? null : mapPath(project.name),
    project?.map ?? null,
    `${starts} ${turn}`,
  );
  if (map !== null && map.chat !== drawer) setDrawer(map.chat);
  const [view, setView] = useState<string | null>(null);
  const [part, setPart] = useState<string | null>(null);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  const shown = map?.diagrams.find(({ name }) => name === view) ?? map?.diagrams[0] ?? null;
  const ref =
    shown === null || project === undefined
      ? null
      : { kind: "map" as const, owner: project.name, name: shown.name };
  const actions = useDiagramActions(ref, shown?.title ?? "", true);

  async function draw() {
    if (project === undefined) return;
    setAsking(true);
    setRefused(null);
    try {
      await window.openfleet.agentd.call("POST", mapPath(project.name), {});
    } catch (failure) {
      setRefused(problem(failure));
    } finally {
      setAsking(false);
      again();
    }
  }
  const openDrawer = () => {
    if (map !== null && map.chat !== null) onOpen({ kind: "chat", id: map.chat, title: "" });
  };

  if (map === null || shown === null || ref === null || project === undefined) {
    return (
      <div className="map-view">
        <aside className="usage-side" aria-label="Map views">
          <h2 id="view-map">Map</h2>
        </aside>
        <section className="map-main" aria-label="Map">
          {map !== null ? (
            <NoMap
              map={map}
              busy={asking}
              error={refused}
              onDraw={() => void draw()}
              onOpenChat={openDrawer}
              onOpenSettings={onOpenSettings}
            />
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

  const several = map.repos.length > 1;
  const tones = several ? tonesOf(shown, map.repos) : NO_TONES;
  const leaves = {
    parts: shown.parts.filter(({ group }) => group !== null && left.has(group)).map(({ id }) => id),
    frames: [...left],
  };
  const picked = shown.parts.find(({ id }) => id === part && !leaves.parts.includes(id)) ?? null;
  const failed = refused ?? actions.error ?? error;
  const toggle = (name: string) =>
    setLeft((now) => {
      const next = new Set(now);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  return (
    <div className="map-view">
      <aside className="usage-side map-side" aria-label="Map views">
        <h2 id="view-map">Map</h2>
        <Age
          map={map}
          busy={asking}
          onDraw={() => void draw()}
          onOpenChat={openDrawer}
          onOpenSettings={onOpenSettings}
        />
        {several && <Repos repos={map.repos} view={shown} tones={tones} left={left} onToggle={toggle} />}
        <h3>View</h3>
        <List label="View">
          {map.diagrams.map(({ name, title }) => (
            <ListRow
              key={name}
              title={title}
              selected={name === shown.name}
              onClick={() => {
                setView(name);
                setPart(null);
              }}
            />
          ))}
        </List>
        <Origin map={map} file={shown.file} project={project.name} />
      </aside>
      <section className="map-main" aria-label={shown.title}>
        <header className="map-header">
          <h3>{project.name}</h3>
          <p>{countsOf(shown)}</p>
          {shown.parts.length > 0 && (
            <Menu
              label="Find a part"
              text={
                <>
                  <Icon name="search" size="sm" /> Find a part
                </>
              }
              items={shown.parts
                .filter(({ id }) => !leaves.parts.includes(id))
                .map(({ id, label, group }) => [label, () => setPart(id), undefined, { note: group ?? undefined }])}
            />
          )}
          <Button onClick={() => onAsk(`About the project map (${shown.title}): `)}>Ask about the map</Button>
          {actions.save}
        </header>
        {failed !== null && (
          <p className="error" role="alert">
            {failed}
          </p>
        )}
        <div className="diagram-canvas">
          <DiagramFrame
            of={ref}
            diagram={shown}
            shown={{ picked: picked?.id ?? null, leaves, tones }}
            onPick={setPart}
          />
        </div>
      </section>
      {picked !== null && (
        <Part
          part={picked}
          view={shown}
          tones={tones}
          onClose={() => setPart(null)}
          onAsk={onAsk}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

interface Drawing {
  map: ProjectMap;
  busy: boolean;
  onDraw(): void;
  onOpenChat(): void;
  onOpenSettings(): void;
}

function NoMap({ map, busy, error, onDraw, onOpenChat, onOpenSettings }: Drawing & { error: string | null }) {
  if (map.drawing) {
    return (
      <Empty icon="map" action={<Button onClick={onOpenChat}>Open the chat</Button>}>
        A chat is drawing the map. It shows here once it is done.
      </Empty>
    );
  }
  if (map.problem !== null) {
    return (
      <Empty
        icon="map"
        action={
          <Button variant="primary" onClick={onOpenSettings}>
            Open Settings
          </Button>
        }
      >
        No map yet. {map.problem}
      </Empty>
    );
  }
  return (
    <Empty
      icon="map"
      error={error}
      action={
        <Button variant="primary" disabled={busy} onClick={onDraw}>
          Draw the map
        </Button>
      }
    >
      No map yet. A chat reads every repository and draws how they connect.
    </Empty>
  );
}

/** How far the code has moved on since the map was drawn, or that it is being drawn. */
function Age({ map, busy, onDraw, onOpenChat, onOpenSettings }: Drawing) {
  if (map.drawing) {
    return (
      <p className="map-age" role="status">
        <span>A chat is drawing it again</span>
        <Button variant="link" onClick={onOpenChat}>
          Open
        </Button>
      </p>
    );
  }
  if (!map.stale) return null;
  return (
    <p className="map-age" data-stale role="status">
      <Icon name="warning" size="sm" />
      <span>{behindOf(map.repos)}</span>
      {map.problem === null ? (
        <Button variant="link" disabled={busy} onClick={onDraw}>
          Redraw
        </Button>
      ) : (
        <Button variant="link" title={map.problem} onClick={onOpenSettings}>
          Turn on Diagrams
        </Button>
      )}
    </p>
  );
}

const chatState = (state: string) => stateOf({ state } as Parameters<typeof stateOf>[0]);
const count = (n: number) => `${n} part${n === 1 ? "" : "s"}`;
const swatch = (tone: Tone | undefined) =>
  tone === undefined ? undefined : { background: `light-dark(${tone[0]}, ${tone[1]})` };

function Repos({
  repos,
  view,
  tones,
  left,
  onToggle,
}: {
  repos: readonly MapRepo[];
  view: Diagram;
  tones: ReadonlyMap<string, Tone>;
  left: ReadonlySet<string>;
  onToggle(name: string): void;
}) {
  const names = [...tones.keys()].filter((name) => repos.some((repo) => repo.name === name));
  return (
    <>
      <h3>Repos</h3>
      <ul className="map-repos" aria-label="Repos">
        {names.map((name) => (
          <li key={name}>
            <label>
              <input type="checkbox" checked={!left.has(name)} onChange={() => onToggle(name)} />
              <i style={swatch(tones.get(name))} aria-hidden />
              <span>{name}</span>
              <small>{count(view.parts.filter(({ group }) => group === name).length)}</small>
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}

/** What the map was made from, and where it is. */
function Origin({ map, file, project }: { map: ProjectMap; file: string; project: string }) {
  const read = readAt(map.repos);
  const folder = file.slice(0, file.lastIndexOf("/") + 1);
  return (
    <footer>
      {map.known ? (
        <>
          Drawn from what a lead read at{" "}
          {read.map(({ name, branch, commit }, at) => (
            <span key={name} title={name || project}>
              {at > 0 && ", "}
              {read.length > 1 && `${name} `}
              {branch} <code>{commit}</code>
            </span>
          ))}
          . Each file it names was in the code then.
        </>
      ) : (
        "Written by hand, so how old it is isn’t known."
      )}{" "}
      <code>{folder}</code>
    </footer>
  );
}

function Part({
  part,
  view,
  tones,
  onClose,
  onAsk,
  onOpen,
}: {
  part: DiagramPart;
  view: Diagram;
  tones: ReadonlyMap<string, Tone>;
  onClose(): void;
  onAsk(text: string): void;
  onOpen(target: Target): void;
}) {
  const { callers, calls } = neighboursOf(view, part);
  const source = part.source ?? null;
  const chats = part.chats ?? [];
  // Beside its repository's frame, the path from that repository says enough.
  const path = source !== null && part.group !== null && source.startsWith(`${part.group}/`)
    ? source.slice(part.group.length + 1)
    : source;
  return (
    <aside className="map-part" aria-label={part.label}>
      <header>
        <Icon name={KIND_ICONS[part.kind ?? ""] ?? "page"} />
        <h3>{part.label}</h3>
        <IconButton icon="close" label="Close" onClick={onClose} />
      </header>
      <p className="map-part-place">
        {part.group ?? part.kind}
        {path !== null ? (
          <>
            {" · "}
            <code title={source!}>{path}</code>
          </>
        ) : (
          part.sublabel !== null && ` · ${part.sublabel}`
        )}
      </p>
      {part.detail !== null && <p>{part.detail}</p>}
      <Neighbours title="Called by" of={callers} tones={tones} />
      <Neighbours title="Calls" of={calls} tones={tones} />
      {chats.length > 0 && (
        <>
          <h4>Recent chats</h4>
          <ul className="map-chats">
            {chats.map(({ id, title, state, merged }) => (
              <li key={id}>
                <button type="button" onClick={() => onOpen({ kind: "chat", id, title })}>
                  <span className="ui-dot" data-tone={merged ? "done" : chatState(state).dot} aria-hidden />
                  <span>{title}</span>
                  <small>{merged ? "merged" : chatState(state).label.toLowerCase()}</small>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="map-part-actions">
        {source !== null && <Button onClick={() => onOpen({ kind: "file", path: source })}>Open the file</Button>}
        <Button onClick={() => onAsk(`About ${part.label}${source === null ? "" : ` (\`${source}\`)`}: `)}>
          Ask about it
        </Button>
      </div>
    </aside>
  );
}

function Neighbours({ title, of, tones }: { title: string; of: Neighbour[]; tones: ReadonlyMap<string, Tone> }) {
  if (of.length === 0) return null;
  return (
    <>
      <h4>{title}</h4>
      <ul aria-label={title}>
        {of.map(({ key, group, text }) => {
          const tone = group === null ? undefined : tones.get(group);
          return (
            <li key={key}>
              {group !== null && (
                <span style={tone && { color: `light-dark(${tone[0]}, ${tone[1]})` }}>{group}</span>
              )}
              {text}
            </li>
          );
        })}
      </ul>
    </>
  );
}
