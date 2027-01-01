// The Visual view: the workflow's steps on a React Flow canvas, a palette of blocks over its lower
// edge and the inspector beside it (docs/design/13-workflow-editor.png). It edits plain data
// (graph.ts); the panel writes each edit into the file's text (yamlDoc.ts), so the YAML view and
// the file's comments stay in step. A connection the format cannot hold is refused while it is
// drawn, and the refusal says why.

import {
  Background,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type EdgeProps,
  type FinalConnectionState,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { Avatar } from "../design/Avatar";
import { Icon, type IconName } from "../design/Icon";
import { useTip } from "../design/Term";
import type { LiveState } from "../tasks/state";
import {
  addStep,
  addTo,
  canConnect,
  connect,
  definitionOf,
  disconnect,
  isObject,
  nodeOf,
  removeStep,
  stepOf,
  stepsOf,
  takes,
  toGraph,
  WIDTH,
  type Data,
  type EdgeKind,
  type GraphNode,
  type StepKind,
} from "./graph";
import { Inspector } from "./Inspector";
import { modelText, type RoleRow } from "./roles";
import type { FieldError } from "./SchemaForm";
import { errorAt, getIn, type Schema } from "./schema";

interface CanvasProps {
  schema: Schema | null;
  data: Data;
  state: LiveState | null;
  roles: readonly RoleRow[];
  error: FieldError | null;
  onChange(data: Data): void;
  /** Shows the Roles page, on a role when one is named. */
  onRoles(name?: string): void;
  /** What the inspector shows with no step picked: the workflow's own settings. */
  children: ReactNode;
}

type BlockNode = Node<{ graph: GraphNode; invalid: boolean }, "block">;
type LineEdge = Edge<{ kind: EdgeKind; over?: number; label?: string }, "line">;

const KIND_LABEL: Record<GraphNode["kind"], string> = {
  start: "Start",
  team: "Team",
  agent: "Agent step",
  gate: "Gate",
  parallel: "Parallel steps",
  branch: "Branch",
  end: "End",
  ask: "End",
  sub: "Sub-agent",
  inner: "Parallel agent",
  note: "Note",
};

/** The end's icon, by what it does. */
const END_ICON: Record<string, IconName> = {
  merge: "merge",
  pull_request: "pull",
  report: "file",
};

export function blockIcon(node: GraphNode, data: Data): IconName | null {
  if (node.kind === "parallel") return "parallel";
  if (node.kind === "branch") return "branch";
  if (node.kind === "team") return "workflows";
  if (node.kind === "ask" || node.kind === "gate") return "you";
  if (node.kind !== "end") return null;
  return END_ICON[String(getIn(data, ["end", "action"]))] ?? "check";
}

function Block({ data }: NodeProps<Node<{ graph: GraphNode; invalid: boolean; icon: IconName | null }>>) {
  const { graph, invalid, icon } = data;
  const { kind, label, detail, look } = graph;
  const flows = ["team", "agent", "parallel", "branch"].includes(kind);
  const hangs = kind === "sub" || kind === "inner";
  const wires = kind === "agent" || kind === "parallel" || kind === "branch";
  return (
    <div className="block" data-kind={kind} data-own={label === "+ its own"} data-invalid={invalid}>
      {(flows || kind === "end" || kind === "ask") && (
        <Handle type="target" position={Position.Left} isConnectable={flows || kind === "end"} />
      )}
      <span className="block-title">
        {look !== undefined && <Avatar name={label} look={look} />}
        {icon !== null && kind !== "gate" && <Icon name={icon} size="sm" />}
        <strong title={label}>{label}</strong>
      </span>
      {detail && (
        <span className="block-detail" title={detail}>
          {detail}
        </span>
      )}
      {(flows || kind === "start") && (
        <Handle type="source" position={Position.Right} isConnectable={wires} />
      )}
      {hangs && <Handle type="target" position={Position.Top} isConnectable={false} />}
      {(kind === "agent" || kind === "parallel") && (
        <Handle type="source" id="children" position={Position.Bottom} isConnectable={false} />
      )}
      {/* The lines over the steps leave and arrive at the top. */}
      {wires && <Handle type="source" id="over" position={Position.Top} isConnectable={false} />}
      {(wires || kind === "end") && (
        <Handle type="target" id="under" position={Position.Top} isConnectable={false} />
      )}
    </div>
  );
}

/** How far a line over the steps ends from the step it goes to. */
const SHORT = 5;

function Line(props: EdgeProps<LineEdge>) {
  const { id, data, sourceX, sourceY, targetX, targetY, selected } = props;
  if (data?.over === undefined) {
    const [path] = getBezierPath(props);
    return <BaseEdge id={id} path={path} />;
  }
  // A step that loops on itself: out on the right of its middle, and back on the left.
  const aside = Math.abs(sourceX - targetX) < 1 ? 30 : 0;
  const from = sourceX + aside;
  const to = targetX - aside;
  const { over, label } = data;
  return (
    <>
      <BaseEdge id={id} path={`M ${from} ${sourceY} V ${over} H ${to} V ${targetY - SHORT}`} />
      <EdgeLabelRenderer>
        <div
          className="line-label"
          data-selected={selected}
          style={{ transform: `translate(${Math.max(from, to)}px, ${over - 3}px) translate(-100%, -100%)` }}
        >
          {label}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

const NODE_TYPES = { block: Block };
const EDGE_TYPES = { line: Line };

/** The palette's blocks, each with what it adds. */
const PALETTE = [
  ["agent", "Agent", "Adds a step where one agent does one job."],
  [
    "sub_agents",
    "Sub-agents",
    "Lets an agent step start helpers, each on its own part of the job.",
  ],
  [
    "gate",
    "Gate",
    "Adds a stop where the work waits for you: approve it, or send it back with a comment.",
  ],
  ["loop", "Loop", "Repeats a step until its check passes, for as many rounds as you allow."],
  ["parallel", "Parallel", "Adds a step where two or more agents work at the same time."],
] as const;
type PaletteBlock = (typeof PALETTE)[number][0];

function PaletteButton({
  label,
  adds,
  able,
  onAdd,
}: {
  label: string;
  adds: string;
  /** Whether a step can take the block. */
  able: boolean;
  onAdd(): void;
}) {
  const { props, tip } = useTip(able ? adds : `${adds} Add an agent first.`);
  return (
    <>
      {/* Not `disabled`, which would keep the keyboard, and so the tooltip, from it. */}
      <button {...props} type="button" aria-disabled={!able} onClick={able ? onAdd : undefined}>
        <Icon name="add" size="sm" />
        {label}
      </button>
      {tip}
    </>
  );
}

/** The room the canvas leaves around the steps, and where their row starts. */
const EDGE = 12;
const ROW_Y = 150;
/** Any smaller could not be read: a longer workflow is scrolled to. */
const LEAST_ZOOM = 0.65;

export function WorkflowCanvas({
  schema,
  data,
  state,
  roles,
  error,
  onChange,
  onRoles,
  children,
}: CanvasProps) {
  const graph = useMemo(
    () => toGraph(data, (agent) => modelText(state, data, roles, agent)),
    [data, state, roles],
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const picked = graph.nodes.find((each) => each.id === selected) ?? null;
  // A sub-agent is edited on its step: `sub:<step>:<n>`.
  const editing =
    picked?.kind === "sub"
      ? (graph.nodes.find((each) => each.id === nodeOf(picked.id.split(":")[1])) ?? null)
      : picked !== null && definitionOf(picked) !== null
        ? picked
        : null;
  const step = editing ? stepOf(editing.id) : null;
  const selectedStep = step !== null && editing?.kind !== "end" ? step : null;

  // Kept by the data, not by the selection: React Flow measures a new node before it draws it.
  const nodes = graph.nodes.map((each): BlockNode => {
    const still = each.kind === "note" || each.kind === "start" || each.kind === "team";
    return {
      id: each.id,
      type: "block",
      position: { x: each.x, y: each.y },
      style: { width: WIDTH[each.kind] },
      data: {
        graph: each,
        invalid: each.path !== null && each.kind !== "sub" && errorAt(error?.field, each.path),
        icon: blockIcon(each, data),
      } as BlockNode["data"],
      selected: !still && (each.id === selected || each.id === editing?.id),
      selectable: !still,
      focusable: !still,
      draggable: false,
      deletable: /^step:/.test(each.id) && stepsOf(data).length > 1,
      className: `node-${each.kind}`,
      ariaLabel: `${KIND_LABEL[each.kind]}: ${each.label}`,
    };
  });
  const edges = graph.edges.map((each): LineEdge => {
    const over = each.over !== undefined;
    return {
      id: each.id,
      type: "line",
      source: each.source,
      target: each.target,
      sourceHandle: each.kind === "child" ? "children" : over ? "over" : undefined,
      targetHandle: over ? "under" : undefined,
      data: { kind: each.kind, over: each.over, label: each.label },
      deletable: each.deletable,
      selectable: each.deletable,
      selected: each.id === selectedEdge,
      className: over ? "line-over" : undefined,
    };
  });

  const box = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<BlockNode, LineEdge> | null>(null);
  const left = Math.min(...graph.nodes.map((each) => each.x));
  const right = Math.max(...graph.nodes.map((each) => each.x + WIDTH[each.kind]));
  const top = Math.min(
    ...graph.nodes.map((each) => each.y),
    ...graph.edges.map((each) => (each.over ?? 0) - 20),
  );
  // The whole workflow across the canvas, no larger than drawn; again when either changes width.
  const place = useCallback(() => {
    const width = box.current?.clientWidth ?? 0;
    if (width === 0) return;
    const wide = right - left;
    const zoom = Math.max(LEAST_ZOOM, Math.min(1, (width - 2 * EDGE) / wide));
    const x = Math.max(EDGE, (width - wide * zoom) / 2) - left * zoom;
    void flow.current?.setViewport({ x, y: Math.max(ROW_Y, EDGE - top * zoom), zoom });
  }, [left, right, top]);
  useLayoutEffect(() => {
    place();
    const watch = new ResizeObserver(place);
    if (box.current !== null) watch.observe(box.current);
    return () => watch.disconnect();
  }, [place]);

  function change(next: Data, select?: string | null) {
    setRefusal(null);
    setSelectedEdge(null);
    onChange(next);
    if (select !== undefined) setSelected(select);
  }

  function pick(id: string | null) {
    setSelected(id);
    setSelectedEdge(null);
    setRefusal(null);
  }

  function add(block: StepKind) {
    const added = addStep(data, block, selectedStep);
    change(added.data, nodeOf(added.id));
  }

  function addBlock(block: PaletteBlock) {
    if (block !== "sub_agents" && block !== "loop") return add(block);
    const to = takes(data, block, selectedStep);
    if (to === null) return;
    // A step that has them already is shown, for you to change them.
    const next = addTo(data, block, to);
    if (next === null) pick(nodeOf(to));
    else change(next, nodeOf(to));
  }

  const valid = (connection: Connection | Edge) =>
    canConnect(data, connection.source, connection.target)?.refused === null;

  function onConnectEnd(_event: MouseEvent | TouchEvent, connection: FinalConnectionState) {
    if (connection.isValid || !connection.fromNode || !connection.toNode) return;
    const wiring = canConnect(data, connection.fromNode.id, connection.toNode.id);
    setRefusal(wiring?.refused ?? "These two blocks cannot be wired.");
  }

  // A mistake is said at its field; here when the inspector does not show it.
  const wrong = error === null ? null : (graph.nodes.find((each) => wrongAt(each, error)) ?? null);
  const said =
    refusal ??
    (error === null || (wrong !== null && wrong.id === editing?.id)
      ? null
      : wrong === null
        ? editing === null && isObject(data) && FIELDS.test(error.field)
          ? null
          : [error.field, error.message].filter(Boolean).join(": ")
        : `${wrong.label}: ${error.message}`);

  return (
    <div className="workflow-canvas">
      <div className="canvas" aria-label="Workflow canvas" role="group" ref={box}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onInit={(instance) => {
            flow.current = instance;
            place();
          }}
          defaultViewport={{ x: EDGE, y: ROW_Y, zoom: 1 }}
          minZoom={LEAST_ZOOM}
          maxZoom={1.5}
          panOnScroll
          zoomOnDoubleClick={false}
          nodesDraggable={false}
          // A line is taken out from its step's menu too, so it is no stop for the Tab key (#618).
          edgesFocusable={false}
          proOptions={{ hideAttribution: true }}
          isValidConnection={valid}
          onConnect={(connection) => change(connect(data, connection.source, connection.target))}
          onConnectEnd={onConnectEnd}
          onDelete={({ nodes: goneNodes, edges: goneEdges }) => {
            // One edit for both: the edges of a removed step go with it.
            const unwired = goneEdges.reduce((next, each) => disconnect(next, each.id), data);
            const removed = goneNodes.reduce(
              (next, each) => removeStep(next, stepOf(each.id) ?? ""),
              unwired,
            );
            change(removed, goneNodes.length > 0 ? null : undefined);
          }}
          onNodesChange={(changes) => {
            // The keyboard picks a node with Enter, and leaves it with Escape.
            for (const each of changes) {
              if (each.type !== "select") continue;
              if (each.selected) pick(each.id);
              else setSelected((now) => (now === each.id ? null : now));
            }
          }}
          onNodeClick={(_event, clicked) => pick(clicked.selectable === false ? null : clicked.id)}
          onEdgeClick={(_event, clicked) => {
            pick(null);
            if (clicked.deletable) setSelectedEdge(clicked.id);
          }}
          onPaneClick={() => pick(null)}
        >
          <Background gap={18} size={1.5} />
        </ReactFlow>
        <div className="canvas-foot">
          {said !== null && (
            <p className="error" role="alert">
              {said}
            </p>
          )}
          <div className="block-palette" role="group" aria-label="Add a block">
            {PALETTE.map(([block, label, adds]) => (
              <PaletteButton
                key={block}
                label={label}
                adds={adds}
                able={(block !== "sub_agents" && block !== "loop") || takes(data, block, null) !== null}
                onAdd={() => addBlock(block)}
              />
            ))}
          </div>
        </div>
      </div>
      <aside className="inspector" aria-label="Inspector">
        {editing === null ? (
          children
        ) : (
          <Inspector
            // By place, not by id: a step being renamed keeps its fields and their focus.
            key={editing.path?.join(".")}
            schema={schema}
            data={data}
            state={state}
            roles={roles}
            error={error}
            node={editing}
            icon={blockIcon(editing, data)}
            onChange={change}
            onBranch={() => add("branch")}
            onRoles={onRoles}
          />
        )}
      </aside>
    </div>
  );
}

/** The workflow's own fields, which the inspector shows with no step picked. */
const FIELDS = /^(name|description|roles|team|messaging|gates|review|finish|allow_weaker_lead)(\.|$)/;

const wrongAt = (node: GraphNode, error: FieldError) =>
  node.path !== null && node.kind !== "sub" && node.kind !== "parallel"
    ? errorAt(error.field, node.path)
    : node.kind === "parallel" && node.path !== null && errorAt(error.field, node.path) &&
      !errorAt(error.field, [...node.path, "parallel", "steps"]);
