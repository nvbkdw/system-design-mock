// Group membership, derived from geometry rather than stored. A box belongs to
// the innermost group around it; a group nests in the smallest group that fully
// encloses it. The canvas (moving a group's contents) and the Mermaid export
// (subgraphs) share this, so what moves together is what exports together.
import type { Diagram, DiagramGroup, DiagramNode } from "./types";

interface Point {
  x: number;
  y: number;
}

/**
 * The saved model has no box sizes, so membership tests a nominal center: the
 * real center of a minimum-size box (see .box / .box-text in diagram.css) and
 * always a point inside any box, however its label stretches it.
 */
const NOMINAL_HALF: Record<"text" | "box", Point> = { text: { x: 30, y: 14 }, box: { x: 60, y: 24 } };

export const anchorOf = (node: Pick<DiagramNode, "x" | "y" | "shape">): Point => {
  const half = NOMINAL_HALF[node.shape === "text" ? "text" : "box"];
  return { x: node.x + half.x, y: node.y + half.y };
};

const area = (g: DiagramGroup) => g.width * g.height;

const containsPoint = (g: DiagramGroup, p: Point) => p.x >= g.x && p.x <= g.x + g.width && p.y >= g.y && p.y <= g.y + g.height;

const containsRect = (outer: DiagramGroup, inner: DiagramGroup) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/** The smallest candidate, or undefined. */
function smallest(candidates: DiagramGroup[]): DiagramGroup | undefined {
  return candidates.reduce<DiagramGroup | undefined>((best, g) => (!best || area(g) < area(best) ? g : best), undefined);
}

export interface GroupTree {
  /** Child id (box or group) → id of the group that directly contains it. */
  parent: Map<string, string>;
  /** Group id → nesting depth, 0 for a top-level group. */
  depth: Map<string, number>;
}

export function groupTree({ nodes, groups }: Pick<Diagram, "nodes" | "groups">): GroupTree {
  const parent = new Map<string, string>();
  groups.forEach((g, i) => {
    // Identical rectangles nest by list order so neither contains the other.
    const outer = smallest(groups.filter((h, j) => h !== g && containsRect(h, g) && (area(h) > area(g) || j < i)));
    if (outer) parent.set(g.id, outer.id);
  });
  for (const node of nodes) {
    const anchor = anchorOf(node);
    const outer = smallest(groups.filter((g) => containsPoint(g, anchor)));
    if (outer) parent.set(node.id, outer.id);
  }

  const depth = new Map<string, number>();
  const depthOf = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const up = parent.get(id);
    const d = up === undefined ? 0 : depthOf(up) + 1;
    depth.set(id, d);
    return d;
  };
  groups.forEach((g) => depthOf(g.id));
  return { parent, depth };
}

/** Every box and group inside the given groups, at any depth (excluding the groups themselves). */
export function contentsOf(tree: GroupTree, groupIds: ReadonlySet<string>): Set<string> {
  const inside = new Set<string>();
  for (const id of tree.parent.keys()) {
    for (let up = tree.parent.get(id); up !== undefined; up = tree.parent.get(up)) {
      if (groupIds.has(up)) {
        if (!groupIds.has(id)) inside.add(id);
        break;
      }
    }
  }
  return inside;
}
