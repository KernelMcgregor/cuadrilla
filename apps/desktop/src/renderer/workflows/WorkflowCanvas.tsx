// The Workflows panel's Visual view: the workflow's steps on a React Flow canvas, a palette of
// blocks under it and an inspector beside it (mockup docs/design/13-workflow-editor.png). It
// edits plain data (graph.ts); the panel writes each edit into the file's text (yamlDoc.ts), so
// the YAML view and the file's comments stay in step. A connection the format cannot hold is
// refused while it is drawn, and the refusal says why.

import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Connection,
  type Edge,
  type FinalConnectionState,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMemo, useState } from "react";
import { parse as parseYaml, stringify } from "yaml";

import {
  addEnd,
  addStep,
  addTo,
  canConnect,
  connect,
  definitionOf,
  disconnect,
  moveStep,
  putIn,
  removeStep,
  renameStep,
  stepOf,
  stepsOf,
  toGraph,
  type Data,
  type GraphNode,
  type StepKind,
} from "./graph";
import { SchemaFields, type FieldError, type FormExtras } from "./SchemaForm";
import { errorAt, getIn, resolve, type Path, type Schema } from "./schema";

interface CanvasProps {
  schema: Schema;
  data: Data;
  error: FieldError | null;
  onChange(data: Data): void;
}

type BlockNode = Node<{ graph: GraphNode; invalid: boolean }, "block">;

const KIND_LABEL: Record<GraphNode["kind"], string> = {
  start: "Start",
  team: "Team",
  agent: "Agent step",
  gate: "Gate",
  parallel: "Parallel steps",
  branch: "Branch",
  end: "End",
  sub: "Sub-agent",
  inner: "Agent step",
};

function Block({ data }: NodeProps<BlockNode>) {
  const { graph, invalid } = data;
  const wired = graph.kind !== "sub" && graph.kind !== "inner";
  return (
    <div className="block" data-kind={graph.kind} data-invalid={invalid}>
      {wired && graph.kind !== "start" && <Handle type="target" position={Position.Left} />}
      <span className="block-kind">{KIND_LABEL[graph.kind]}</span>
      <strong>{graph.label}</strong>
      {graph.detail && <span className="block-detail">{graph.detail}</span>}
      {wired && graph.kind !== "end" && <Handle type="source" position={Position.Right} />}
      {(graph.kind === "sub" || graph.kind === "inner") && (
        <Handle type="target" position={Position.Top} isConnectable={false} />
      )}
      {(graph.kind === "agent" || graph.kind === "parallel") && (
        <>
          <Handle type="source" id="children" position={Position.Bottom} isConnectable={false} />
          {/* A loop arcs above the steps, from its step back to where it goes. */}
          <Handle type="source" id="loop" position={Position.Top} isConnectable={false} />
        </>
      )}
      {wired && graph.kind !== "start" && graph.kind !== "end" && (
        <Handle type="target" id="back" position={Position.Top} isConnectable={false} />
      )}
    </div>
  );
}

const NODE_TYPES = { block: Block };

const PALETTE: [StepKind | "sub_agents" | "loop" | "end", string][] = [
  ["agent", "Agent"],
  ["sub_agents", "Sub-agents"],
  ["gate", "Gate"],
  ["loop", "Loop"],
  ["parallel", "Parallel"],
  ["branch", "Branch"],
  ["end", "End"],
];

export function WorkflowCanvas({ schema, data, error, onChange }: CanvasProps) {
  const graph = useMemo(() => toGraph(data), [data]);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const node = graph.nodes.find((each) => each.id === selected) ?? null;
  // A sub-agent is edited on its step: `sub:<step>:<n>`.
  const parent = node?.kind === "sub" ? `step:${node.id.split(":")[1]}` : null;
  const editing = parent ? (graph.nodes.find((each) => each.id === parent) ?? node) : node;
  const edge = graph.edges.find((each) => each.id === selectedEdge && each.deletable) ?? null;
  const step = editing ? stepOf(editing.id) : null;
  const selectedStep = step !== null && step !== "end" ? step : null;

  const nodes: BlockNode[] = graph.nodes.map((each) => ({
    id: each.id,
    type: "block",
    position: { x: each.x, y: each.y },
    data: { graph: each, invalid: each.path !== null && errorAt(error?.field, each.path) },
    selected: each.id === selected,
    draggable: false,
    deletable: stepOf(each.id) !== null && each.id !== "end" && stepsOf(data).length > 1,
    ariaLabel: `${KIND_LABEL[each.kind]}: ${each.label}`,
  }));
  const edges: Edge[] = graph.edges.map((each) => ({
    id: each.id,
    source: each.source,
    target: each.target,
    sourceHandle: each.kind === "child" ? "children" : each.kind === "loop" ? "loop" : undefined,
    targetHandle: each.kind === "loop" ? "back" : undefined,
    label: each.label,
    deletable: each.deletable,
    selected: each.id === selectedEdge,
    animated: false,
    type: each.kind === "loop" ? "smoothstep" : "default",
    className: `edge-${each.kind}`,
    markerEnd: each.kind === "child" ? undefined : { type: MarkerType.ArrowClosed },
  }));

  function change(next: Data, select?: string) {
    setRefusal(null);
    setSelectedEdge(null);
    onChange(next);
    if (select !== undefined) setSelected(select);
  }

  function addBlock(block: (typeof PALETTE)[number][0]) {
    if (block === "end") return change(addEnd(data), "end");
    if (block === "sub_agents" || block === "loop") {
      const next = selectedStep ? addTo(data, block, selectedStep) : null;
      if (next) change(next);
      return;
    }
    const added = addStep(data, block, selectedStep);
    change(added.data, `step:${added.id}`);
  }

  const canAdd = (block: (typeof PALETTE)[number][0]) =>
    block === "sub_agents" || block === "loop"
      ? selectedStep !== null && addTo(data, block, selectedStep) !== null
      : block !== "end" || !("end" in data);

  const valid = (connection: Connection | Edge) =>
    canConnect(data, connection.source, connection.target)?.refused === null;

  function onConnectEnd(_event: MouseEvent | TouchEvent, state: FinalConnectionState) {
    if (state.isValid || !state.fromNode || !state.toNode) return;
    const wiring = canConnect(data, state.fromNode.id, state.toNode.id);
    setRefusal(wiring?.refused ?? "These two blocks cannot be wired.");
  }

  return (
    <div className="workflow-canvas">
      <div className="canvas-column">
        <div className="canvas" aria-label="Workflow canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            fitView
            fitViewOptions={{ maxZoom: 1 }}
            nodesDraggable={false}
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
              change(removed, goneNodes.length > 0 ? "" : undefined);
            }}
            onNodeClick={(_event, clicked) => {
              setSelected(clicked.id);
              setSelectedEdge(null);
            }}
            onEdgeClick={(_event, clicked) => setSelectedEdge(clicked.id)}
            onPaneClick={() => {
              setSelected(null);
              setSelectedEdge(null);
            }}
          >
            <Background gap={16} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <p className="canvas-status" role="status">
          {refusal ??
            (edge
              ? `${edge.kind === "loop" ? "Loop" : edge.kind === "case" ? "Case" : "Otherwise"}: ${edge.label ?? ""}`
              : "Steps run left to right. Draw from a step back to loop, or from a branch forward to add a case.")}
          {edge && refusal === null && (
            <button type="button" onClick={() => change(disconnect(data, edge.id))}>
              Remove {edge.kind === "loop" ? "loop" : edge.kind === "case" ? "case" : "otherwise"}
            </button>
          )}
        </p>
        <div className="block-palette" role="toolbar" aria-label="Add a block">
          {PALETTE.map(([block, label]) => (
            <button
              key={block}
              type="button"
              disabled={!canAdd(block)}
              onClick={() => addBlock(block)}
            >
              + {label}
            </button>
          ))}
        </div>
      </div>
      <Inspector
        schema={schema}
        data={data}
        error={error}
        graph={graph.nodes}
        node={editing}
        onSelect={setSelected}
        onChange={change}
      />
    </div>
  );
}

interface InspectorProps {
  schema: Schema;
  data: Data;
  error: FieldError | null;
  graph: GraphNode[];
  node: GraphNode | null;
  onSelect(id: string | null): void;
  onChange(data: Data, select?: string): void;
}

/** The selected block's fields, from the schema's definition of its kind. */
function Inspector({ schema, data, error, graph, node, onSelect, onChange }: InspectorProps) {
  const editable = graph.filter((each) => definitionOf(each) !== null && each.kind !== "sub");
  const definition = node ? definitionOf(node) : null;
  const path = node?.path ?? null;
  const value = path ? getIn(data, path) : undefined;
  const step = node ? stepOf(node.id) : null;
  const steps = stepsOf(data);

  function edit(next: Record<string, unknown>) {
    if (!path) return;
    const oldId = (value as Data | undefined)?.id;
    const newId = next.id;
    // A new id is taken by every reference to the step, and the step stays selected; agentd
    // says when the id is not one an id may be.
    if (typeof oldId === "string" && typeof newId === "string" && newId !== oldId) {
      const renamed = renameStep(putIn(data, path, { ...next, id: oldId }) as Data, oldId, newId);
      onChange(renamed, node?.kind === "inner" ? node.id : `step:${newId}`);
      return;
    }
    onChange(
      putIn(
        data,
        path,
        path[0] === "end" && Object.keys(next).length === 0 ? undefined : next,
      ) as Data,
    );
  }

  return (
    <aside className="inspector" aria-label="Inspector">
      <label>
        Block
        <select value={node?.id ?? ""} onChange={(event) => onSelect(event.target.value || null)}>
          <option value="">(none)</option>
          {editable.map((each) => (
            <option key={each.id} value={each.id}>
              {KIND_LABEL[each.kind]}: {each.label}
            </option>
          ))}
        </select>
      </label>
      {node === null ? (
        <p className="hint">Pick a block on the canvas to edit it, or add one from the palette.</p>
      ) : definition === null || !path || !schema.$defs?.[definition] ? (
        <p className="hint">
          {node.kind === "team"
            ? "This workflow has no steps: its lead and team run the task. Add a block to give it steps."
            : "A chat starts here, from your message."}
        </p>
      ) : (
        <>
          <h4>
            {KIND_LABEL[node.kind]}: {node.label}
          </h4>
          {step !== null && step !== "end" && (
            <div className="inspector-actions">
              <button
                type="button"
                disabled={steps[0]?.id === step}
                onClick={() => onChange(moveStep(data, step, -1))}
              >
                Move earlier
              </button>
              <button
                type="button"
                disabled={steps.at(-1)?.id === step}
                onClick={() => onChange(moveStep(data, step, 1))}
              >
                Move later
              </button>
              <button
                type="button"
                disabled={steps.length <= 1}
                onClick={() => onChange(removeStep(data, step), "")}
              >
                Remove step
              </button>
            </div>
          )}
          <SchemaFields
            // By place, not by id: a step being renamed keeps its fields and their focus.
            key={path.join(".")}
            root={schema}
            schema={resolve(schema, schema.$defs[definition])}
            value={value as Record<string, unknown>}
            path={path}
            error={error}
            onChange={edit}
            extras={EXTRAS}
          />
        </>
      )}
    </aside>
  );
}

const EXTRAS: FormExtras = {
  other: ({ id, value, onChange }) => <FlowInput id={id} value={value} onChange={onChange} />,
  // A parallel step's own steps are edited on their nodes.
  hidden: (path: Path) => path.at(-1) === "steps" && path.at(-2) === "parallel",
};

/** A value the form has no control for (conditions, a branch's cases) as one line of YAML. */
function FlowInput(props: { id: string; value: unknown; onChange(value: unknown): void }) {
  const { id, value, onChange } = props;
  const written = (shown: unknown) =>
    shown === undefined
      ? ""
      : stringify(shown, {
          collectionStyle: "flow",
          flowCollectionPadding: false,
          lineWidth: 0,
        }).trim();
  const [text, setText] = useState(written(value));
  const [wrong, setWrong] = useState(false);
  return (
    <input
      id={id}
      className="flow-yaml"
      value={text}
      placeholder="(default) YAML, e.g. [checks_pass, {max_changed_lines: 400}]"
      aria-invalid={wrong}
      spellCheck={false}
      onChange={(event) => {
        setText(event.target.value);
        if (event.target.value.trim() === "") {
          setWrong(false);
          onChange(undefined);
          return;
        }
        try {
          const read: unknown = parseYaml(event.target.value);
          setWrong(false);
          onChange(read);
        } catch {
          setWrong(true);
        }
      }}
    />
  );
}
