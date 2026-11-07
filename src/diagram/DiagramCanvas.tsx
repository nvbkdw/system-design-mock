// The drawing surface (React Flow). Loaded lazily by DiagramPanel.
import {
  addEdge,
  Background,
  BackgroundVariant,
  ConnectionMode,
  Controls,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type OnNodeDrag,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { BoxNode } from "./BoxNode";
import {
  fromFlow,
  groupZIndex,
  isGroup,
  newId,
  toDiagramEdge,
  toFlowEdge,
  toFlowGroup,
  toFlowNode,
  type BoxData,
  type FlowEdge,
  type FlowNode,
  type GroupData,
} from "./flow";
import { contentsOf, groupTree } from "./groups";
import { GROUP_MIN, GroupNode } from "./GroupNode";
import { LabeledEdge } from "./LabeledEdge";
import { EDGE_STYLES, GROUP_LABEL, hasNote, isDrawn, SHAPE_ORDER, SHAPES, type Diagram, type DiagramEdge, type EdgeStyle, type NodeShape } from "./types";
import "./diagram.css";

const nodeTypes = { box: BoxNode, groupBox: GroupNode };
const GRID = 12;
/** Space a new group leaves around the boxes it wraps; the top also fits its label. */
const GROUP_PAD = { side: 24, top: 48 };
const snap = (v: number, round: (v: number) => number) => round(v / GRID) * GRID;

/** Boxes (and nested groups) being carried along while their group is dragged. */
interface CarriedDrag {
  anchorId: string;
  anchorStart: XYPosition;
  starts: Map<string, XYPosition>;
}
const edgeTypes = { labeled: LabeledEdge };

interface DiagramCanvasProps {
  initial: Diagram;
  onChange(diagram: Diagram): void;
}

export default function DiagramCanvas(props: DiagramCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

function Canvas({ initial, onChange }: DiagramCanvasProps) {
  // Groups first, so they also come first in the DOM, beneath the boxes.
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([...initial.groups.map(toFlowGroup), ...initial.nodes.map(toFlowNode)]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(initial.edges.map(toFlowEdge));
  const { screenToFlowPosition, deleteElements, getNodesBounds } = useReactFlow<FlowNode, FlowEdge>();
  const wrapper = useRef<HTMLDivElement>(null);
  const labelInput = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const addedCount = useRef(0);
  const lastSaved = useRef(JSON.stringify(initial));
  const carried = useRef<CarriedDrag | null>(null);

  const diagram = useMemo(() => fromFlow(nodes, edges), [nodes, edges]);
  const tree = useMemo(() => groupTree(diagram), [diagram]);

  // Report real edits only; selection and measuring changes don't alter the diagram.
  useEffect(() => {
    const json = JSON.stringify(diagram);
    if (json === lastSaved.current) return;
    lastSaved.current = json;
    onChange(diagram);
  }, [diagram, onChange]);

  // Nesting depth is derived from geometry, so stacking and shading are applied at render time.
  const layered = useMemo(
    () =>
      nodes.map((n) => {
        if (!isGroup(n)) return n;
        const depth = tree.depth.get(n.id) ?? 0;
        const zIndex = groupZIndex(depth);
        const className = depth % 2 ? "is-nested" : undefined;
        return n.zIndex === zIndex && n.className === className ? n : { ...n, zIndex, className };
      }),
    [nodes, tree],
  );

  // Dragging a group carries everything inside it; membership is fixed when the drag starts.
  const onNodeDragStart: OnNodeDrag<FlowNode> = (_, node, dragged) => {
    const groupIds = new Set(dragged.filter(isGroup).map((n) => n.id));
    const draggedIds = new Set(dragged.map((n) => n.id));
    const inside = contentsOf(tree, groupIds);
    const starts = new Map(nodes.filter((n) => inside.has(n.id) && !draggedIds.has(n.id)).map((n) => [n.id, n.position]));
    carried.current = starts.size ? { anchorId: node.id, anchorStart: node.position, starts } : null;
  };

  const onNodeDrag: OnNodeDrag<FlowNode> = (_, node) => {
    const drag = carried.current;
    if (!drag || node.id !== drag.anchorId) return;
    const dx = node.position.x - drag.anchorStart.x;
    const dy = node.position.y - drag.anchorStart.y;
    setNodes((ns) =>
      ns.map((n) => {
        const start = drag.starts.get(n.id);
        return start ? { ...n, position: { x: start.x + dx, y: start.y + dy } } : n;
      }),
    );
  };

  const focusLabel = () => requestAnimationFrame(() => labelInput.current?.select());

  const select = useCallback(
    (id: string, kind: "node" | "edge") => {
      setNodes((ns) => ns.map((n) => ({ ...n, selected: kind === "node" && n.id === id })));
      setEdges((es) => es.map((e) => ({ ...e, selected: kind === "edge" && e.id === id })));
      focusLabel();
    },
    [setNodes, setEdges],
  );

  function addNode(shape: NodeShape) {
    const rect = wrapper.current?.getBoundingClientRect();
    if (!rect) return;
    // Place new boxes on a 3×3 grid around the view's center so repeated clicks don't overlap.
    const slot = addedCount.current++ % 9;
    const dx = ((slot % 3) - 1) * 180;
    const dy = (Math.floor(slot / 3) - 1) * 110;
    const position = screenToFlowPosition({ x: rect.left + rect.width / 2 - 60 + dx, y: rect.top + rect.height / 2 - 24 + dy });
    const node: FlowNode = { ...toFlowNode({ id: newId("n"), shape, label: SHAPES[shape].label, ...position }), selected: true };
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), node]);
    setEdges((es) => es.map((e) => ({ ...e, selected: false })));
    focusLabel();
  }

  /** Outlines the selected boxes, or drops an empty group in the middle of the view. */
  function addGroup() {
    const picked = nodes.filter((n) => n.selected);
    let bounds;
    if (picked.length) {
      const b = getNodesBounds(picked);
      const x = snap(b.x - GROUP_PAD.side, Math.floor);
      const y = snap(b.y - GROUP_PAD.top, Math.floor);
      bounds = {
        x,
        y,
        width: snap(b.x + b.width + GROUP_PAD.side, Math.ceil) - x,
        height: snap(b.y + b.height + GROUP_PAD.side, Math.ceil) - y,
      };
    } else {
      const rect = wrapper.current?.getBoundingClientRect();
      if (!rect) return;
      const size = { width: 2 * GROUP_MIN.width, height: 2 * GROUP_MIN.height };
      const center = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      bounds = { x: snap(center.x - size.width / 2, Math.round), y: snap(center.y - size.height / 2, Math.round), ...size };
    }
    const group: FlowNode = { ...toFlowGroup({ id: newId("g"), label: GROUP_LABEL, ...bounds }), selected: true };
    setNodes((ns) => [group, ...ns.map((n) => ({ ...n, selected: false }))]);
    setEdges((es) => es.map((e) => ({ ...e, selected: false })));
    focusLabel();
  }

  const onConnect = useCallback(
    (c: Connection) => {
      if (c.source === c.target) return;
      const edge: DiagramEdge = {
        id: newId("e"),
        source: c.source,
        target: c.target,
        sourceHandle: c.sourceHandle ?? undefined,
        targetHandle: c.targetHandle ?? undefined,
        label: "",
        style: "sync",
      };
      setEdges((es) => addEdge(toFlowEdge(edge), es));
    },
    [setEdges],
  );

  function updateNode(id: string, patch: Partial<BoxData> | Partial<GroupData>) {
    setNodes((ns) =>
      ns.map((n) => {
        if (n.id !== id) return n;
        const data: Partial<BoxData> = { ...n.data, ...patch };
        // Text boxes have no note; drop one left over from a shape change.
        if (!data.note || (data.shape && !hasNote(data.shape))) delete data.note;
        return { ...n, data } as FlowNode;
      }),
    );
  }

  function updateEdge(id: string, patch: Partial<DiagramEdge>) {
    setEdges((es) => es.map((e) => (e.id === id ? { ...toFlowEdge({ ...toDiagramEdge(e), ...patch }), selected: e.selected } : e)));
  }

  const selectedNode = nodes.find((n) => n.selected);
  const selectedEdge = selectedNode ? undefined : edges.find((e) => e.selected);

  return (
    <div className="diagram-flow" ref={wrapper}>
      <ReactFlow
        nodes={layered}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={() => (carried.current = null)}
        onNodeDoubleClick={(_, node) => select(node.id, "node")}
        onEdgeDoubleClick={(_, edge) => select(edge.id, "edge")}
        connectionMode={ConnectionMode.Loose}
        // Selecting a group must not lift its solid fill over the boxes inside it.
        elevateNodesOnSelect={false}
        deleteKeyCode={["Backspace", "Delete"]}
        zoomOnDoubleClick={false}
        snapToGrid
        snapGrid={[GRID, GRID]}
        minZoom={0.3}
        fitView={isDrawn(initial)}
        fitViewOptions={{ maxZoom: 1, padding: 0.2 }}
      >
        <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
        <Controls showInteractive={false} />

        <Panel position="top-left" className="diagram-palette" aria-label="Add a box">
          {SHAPE_ORDER.map((shape) => (
            <button key={shape} type="button" className="palette-btn" title={`Add ${SHAPES[shape].label}: ${SHAPES[shape].hint}`} onClick={() => addNode(shape)}>
              <span className={`palette-icon icon-${shape}`} aria-hidden="true" />
              {SHAPES[shape].label}
            </button>
          ))}
          <span className="palette-sep" aria-hidden="true" />
          <button
            type="button"
            className="palette-btn"
            title="Add Group: outline a service or subsystem. Wraps the selected boxes if any are selected."
            onClick={addGroup}
          >
            <span className="palette-icon icon-group" aria-hidden="true" />
            {GROUP_LABEL}
          </button>
        </Panel>

        <Panel position="bottom-center" className="diagram-inspector">
          {selectedNode && isGroup(selectedNode) ? (
            <>
              <input
                ref={labelInput}
                className="input"
                aria-label="Group label"
                placeholder="Label, e.g. Payments service"
                value={selectedNode.data.label}
                onChange={(e) => updateNode(selectedNode.id, { label: e.target.value })}
              />
              <input
                className="input input-note"
                aria-label="Group note"
                placeholder="Note, e.g. owned by billing team"
                value={selectedNode.data.note ?? ""}
                onChange={(e) => updateNode(selectedNode.id, { note: e.target.value })}
              />
              <button
                type="button"
                className="btn btn-ghost"
                title="Removes the outline only; the boxes inside stay"
                onClick={() => deleteElements({ nodes: [{ id: selectedNode.id }] })}
              >
                Ungroup
              </button>
            </>
          ) : selectedNode ? (
            <>
              {hasNote(selectedNode.data.shape) ? (
                <>
                  <input
                    ref={labelInput}
                    className="input"
                    aria-label="Box label"
                    value={selectedNode.data.label}
                    onChange={(e) => updateNode(selectedNode.id, { label: e.target.value })}
                  />
                  <input
                    className="input input-note"
                    aria-label="Box note"
                    placeholder="Note, e.g. sharded by user_id"
                    value={selectedNode.data.note ?? ""}
                    onChange={(e) => updateNode(selectedNode.id, { note: e.target.value })}
                  />
                </>
              ) : (
                <textarea
                  ref={labelInput}
                  className="input input-text"
                  aria-label="Text"
                  rows={2}
                  value={selectedNode.data.label}
                  onChange={(e) => updateNode(selectedNode.id, { label: e.target.value })}
                />
              )}
              <select
                className="input"
                aria-label="Box shape"
                value={selectedNode.data.shape}
                onChange={(e) => updateNode(selectedNode.id, { shape: e.target.value as NodeShape })}
              >
                {SHAPE_ORDER.map((shape) => (
                  <option key={shape} value={shape}>
                    {SHAPES[shape].label}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn-ghost" onClick={() => deleteElements({ nodes: [{ id: selectedNode.id }] })}>
                Delete
              </button>
            </>
          ) : selectedEdge ? (
            <>
              <input
                ref={labelInput}
                className="input"
                aria-label="Arrow label"
                placeholder="Label, e.g. writes"
                value={selectedEdge.data?.label ?? ""}
                onChange={(e) => updateEdge(selectedEdge.id, { label: e.target.value })}
              />
              <input
                className="input input-note"
                aria-label="Arrow note"
                placeholder="Note, e.g. p99 < 50ms"
                value={selectedEdge.data?.note ?? ""}
                onChange={(e) => updateEdge(selectedEdge.id, { note: e.target.value })}
              />
              <select
                className="input"
                aria-label="Arrow style"
                value={selectedEdge.data?.style ?? "sync"}
                onChange={(e) => updateEdge(selectedEdge.id, { style: e.target.value as EdgeStyle })}
              >
                {(Object.keys(EDGE_STYLES) as EdgeStyle[]).map((style) => (
                  <option key={style} value={style}>
                    {EDGE_STYLES[style].label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() =>
                  updateEdge(selectedEdge.id, {
                    source: selectedEdge.target,
                    target: selectedEdge.source,
                    sourceHandle: selectedEdge.targetHandle ?? undefined,
                    targetHandle: selectedEdge.sourceHandle ?? undefined,
                  })
                }
              >
                Reverse
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => deleteElements({ edges: [{ id: selectedEdge.id }] })}>
                Delete
              </button>
            </>
          ) : (
            <p className="diagram-hint">
              {!isDrawn(diagram)
                ? "Add a box from the toolbar to start."
                : "Drag from a dot to connect · double-click to edit · Shift-drag to select boxes, then Group to outline a service"}
            </p>
          )}
        </Panel>
      </ReactFlow>
    </div>
  );
}
