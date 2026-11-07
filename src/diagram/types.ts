// The diagram model saved with each question. Independent of React Flow so it
// can be serialized, tested and exported without loading the canvas.

export type NodeShape = "service" | "database" | "queue" | "cache" | "client" | "external" | "text";
export type EdgeStyle = "sync" | "async";

export interface DiagramNode {
  id: string;
  shape: NodeShape;
  label: string;
  /** Secondary annotation shown under the label, e.g. "sharded by user_id". */
  note?: string;
  x: number;
  y: number;
}

export interface DiagramEdge {
  id: string;
  source: string;
  target: string;
  /** Which side of the box the arrow attaches to ("t", "r", "b", "l"). */
  sourceHandle?: string;
  targetHandle?: string;
  label: string;
  /** Secondary annotation shown under the label, e.g. "p99 < 50ms". */
  note?: string;
  style: EdgeStyle;
}

/**
 * A labeled rectangle drawn behind boxes to outline a service or subsystem.
 * Membership is geometric (see groups.ts), so groups can overlap and nest freely.
 */
export interface DiagramGroup {
  id: string;
  label: string;
  /** Secondary annotation shown under the label, e.g. "owned by payments". */
  note?: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Diagram {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  groups: DiagramGroup[];
}

export const emptyDiagram = (): Diagram => ({ nodes: [], edges: [], groups: [] });

/** Anything drawn on the canvas (arrows need boxes, so they don't count on their own). */
export const isDrawn = (diagram: Diagram) => diagram.nodes.length > 0 || diagram.groups.length > 0;

export const GROUP_LABEL = "Group";

export const SHAPES: Record<NodeShape, { label: string; hint: string; mermaid: [open: string, close: string] }> = {
  service: { label: "Service", hint: "API, worker, gateway", mermaid: ["[", "]"] },
  database: { label: "Database", hint: "SQL, KV, object store", mermaid: ["[(", ")]"] },
  queue: { label: "Queue", hint: "Kafka, SQS, stream", mermaid: ["{{", "}}"] },
  cache: { label: "Cache", hint: "Redis, CDN", mermaid: ["([", "])"] },
  client: { label: "Client", hint: "User, browser, app", mermaid: ["((", "))"] },
  external: { label: "External", hint: "Third-party system", mermaid: ["[[", "]]"] },
  // Free text on the canvas: an annotation, not a component. Its label is the text.
  text: { label: "Text", hint: "Free text or a callout", mermaid: ["[", "]"] },
};

/** Text boxes carry their content in the label, so they have no separate note. */
export const hasNote = (shape: NodeShape) => shape !== "text";

export const SHAPE_ORDER = Object.keys(SHAPES) as NodeShape[];

export const EDGE_STYLES: Record<EdgeStyle, { label: string; mermaid: string }> = {
  sync: { label: "Request", mermaid: "-->" },
  async: { label: "Async", mermaid: "-.->" },
};

/** `{ note }` when there is one, so empty notes aren't saved. */
export const withNote = (note: unknown): { note?: string } => (typeof note === "string" && note ? { note } : {});

/** Coerces saved data into a valid diagram, dropping anything malformed. */
export function normalizeDiagram(value: unknown): Diagram {
  const raw = (value ?? {}) as Partial<Diagram>;
  const nodes = (Array.isArray(raw.nodes) ? raw.nodes : []).filter(
    (n): n is DiagramNode => !!n && typeof n.id === "string" && n.shape in SHAPES && Number.isFinite(n.x) && Number.isFinite(n.y),
  );
  const ids = new Set(nodes.map((n) => n.id));
  const edges = (Array.isArray(raw.edges) ? raw.edges : []).filter(
    (e): e is DiagramEdge => !!e && typeof e.id === "string" && ids.has(e.source) && ids.has(e.target),
  );
  const groups = (Array.isArray(raw.groups) ? raw.groups : []).filter(
    (g): g is DiagramGroup =>
      !!g && typeof g.id === "string" && [g.x, g.y, g.width, g.height].every(Number.isFinite) && g.width > 0 && g.height > 0,
  );
  return {
    nodes: nodes.map(({ note, ...n }) => ({ ...n, label: String(n.label ?? ""), ...withNote(note) })),
    edges: edges.map(({ note, ...e }) => ({ ...e, label: String(e.label ?? ""), ...withNote(note), style: e.style === "async" ? "async" : "sync" })),
    groups: groups.map(({ note, ...g }) => ({ ...g, label: String(g.label ?? ""), ...withNote(note) })),
  };
}
