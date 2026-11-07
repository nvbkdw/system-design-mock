import { describe, expect, it } from "vitest";
import { contentsOf, groupTree } from "./groups";
import type { DiagramGroup, DiagramNode } from "./types";

const box = (id: string, x: number, y: number): DiagramNode => ({ id, shape: "service", label: id, x, y });
const group = (id: string, x: number, y: number, width: number, height: number): DiagramGroup => ({ id, label: id, x, y, width, height });

describe("groupTree", () => {
  const outer = group("outer", 0, 0, 600, 400);
  const inner = group("inner", 300, 50, 250, 200);
  const side = group("side", 500, 300, 300, 200); // overlaps outer without being inside it
  const nodes = [box("a", 20, 20), box("b", 320, 80), box("c", 700, 350), box("loose", 900, 900), box("edge", 560, 20)];
  const tree = groupTree({ nodes, groups: [outer, inner, side] });

  it("puts each box in the innermost group around its center", () => {
    expect(tree.parent.get("a")).toBe("outer");
    expect(tree.parent.get("b")).toBe("inner");
    expect(tree.parent.get("c")).toBe("side");
    expect(tree.parent.has("loose")).toBe(false);
    // Its top-left is inside outer, but its center (x + 60) is not.
    expect(tree.parent.has("edge")).toBe(false);
  });

  it("nests groups only when fully enclosed", () => {
    expect(tree.parent.get("inner")).toBe("outer");
    expect(tree.parent.has("side")).toBe(false);
    expect(tree.depth).toEqual(new Map([["outer", 0], ["inner", 1], ["side", 0]]));
  });

  it("nests identical rectangles by list order instead of looping", () => {
    const twins = groupTree({ nodes: [], groups: [group("x", 0, 0, 100, 100), group("y", 0, 0, 100, 100)] });
    expect(twins.parent.get("y")).toBe("x");
    expect(twins.parent.has("x")).toBe(false);
  });

  it("lists everything a group carries, at any depth", () => {
    expect(contentsOf(tree, new Set(["outer"]))).toEqual(new Set(["a", "inner", "b"]));
    expect(contentsOf(tree, new Set(["inner"]))).toEqual(new Set(["b"]));
    expect(contentsOf(tree, new Set(["outer", "inner"]))).toEqual(new Set(["a", "b"]));
  });
});
