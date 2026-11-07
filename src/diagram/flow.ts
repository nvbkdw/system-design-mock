// Conversions between the saved diagram model and React Flow's node/edge objects.
import { MarkerType, type Edge, type Node } from "@xyflow/react";
import { withNote, type Diagram, type DiagramEdge, type DiagramGroup, type DiagramNode, type EdgeStyle, type NodeShape } from "./types";

export type BoxData = { label: string; shape: NodeShape; note?: string };
export type BoxNode = Node<BoxData, "box">;
export type GroupData = { label: string; note?: string };
// Not React Flow's built-in "group" type: ours is a free rectangle, not a parent.
export type GroupNode = Node<GroupData, "groupBox">;
export type FlowNode = BoxNode | GroupNode;

export const isGroup = (node: FlowNode): node is GroupNode => node.type === "groupBox";

/** Groups sit below arrows and boxes; nested groups sit above their parents. */
export const groupZIndex = (depth: number) => -1000 + depth;
// Label and note live in data and are drawn by LabeledEdge, so a note can sit under the label.
export type FlowEdge = Edge<{ style: EdgeStyle; label: string; note?: string }, "labeled">;

export const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 9)}`;

export function toFlowNode(node: DiagramNode): BoxNode {
  return {
    id: node.id,
    type: "box",
    position: { x: node.x, y: node.y },
    data: { label: node.label, shape: node.shape, ...withNote(node.note) },
  };
}

export function toFlowGroup(group: DiagramGroup): GroupNode {
  return {
    id: group.id,
    type: "groupBox",
    position: { x: group.x, y: group.y },
    width: group.width,
    height: group.height,
    zIndex: groupZIndex(0),
    data: { label: group.label, ...withNote(group.note) },
  };
}

export function toFlowEdge(edge: DiagramEdge): FlowEdge {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle,
    targetHandle: edge.targetHandle,
    type: "labeled",
    markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 },
    className: edge.style === "async" ? "edge-async" : undefined,
    data: { style: edge.style, label: edge.label, ...withNote(edge.note) },
  };
}

export function toDiagramEdge(edge: FlowEdge): DiagramEdge {
  return {
    id: edge.id,
    source: edge.source,
    target: edge.target,
    ...(edge.sourceHandle && { sourceHandle: edge.sourceHandle }),
    ...(edge.targetHandle && { targetHandle: edge.targetHandle }),
    label: edge.data?.label ?? "",
    ...withNote(edge.data?.note),
    style: edge.data?.style ?? "sync",
  };
}

export function fromFlow(nodes: FlowNode[], edges: FlowEdge[]): Diagram {
  // Whole pixels keep saved data small and stop sub-pixel drags from counting as edits.
  const round = Math.round;
  const diagram: Diagram = { nodes: [], edges: edges.map(toDiagramEdge), groups: [] };
  for (const n of nodes) {
    const { x, y } = n.position;
    if (isGroup(n)) {
      diagram.groups.push({
        id: n.id,
        label: n.data.label,
        ...withNote(n.data.note),
        x: round(x),
        y: round(y),
        width: round(n.width ?? n.measured?.width ?? 0),
        height: round(n.height ?? n.measured?.height ?? 0),
      });
    } else {
      diagram.nodes.push({ id: n.id, shape: n.data.shape, label: n.data.label, ...withNote(n.data.note), x: round(x), y: round(y) });
    }
  }
  return diagram;
}
