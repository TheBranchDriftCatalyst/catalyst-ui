import { expect, it, vi } from "vitest";
import * as renderer from "../../components/InteractiveGraph/utils/layouts";
import { applyCommunityLayout } from "./community";
import { applyDagreLayout } from "./dagre";
import { applyELKLayout } from "./elk";
import { applyForceLayout } from "./force";
import { applyStructuredLayout } from "./structured";
import type { LayoutNode } from "./types";

const dimensions = { width: 640, height: 400 };

interface ExampleNode extends LayoutNode {
  kind: "document" | "review";
}

function graph() {
  const nodes: ExampleNode[] = [
    { id: "draft", name: "Draft", kind: "document" },
    { id: "review", name: "Review", kind: "review" },
  ];
  const edges = [
    { src: "draft", dst: "review", kind: "requests", source: "draft", target: "review" },
  ];
  return { nodes, edges };
}

it("preserves the renderer registry's five layout functions", () => {
  expect(renderer.applyForceLayout).toBe(applyForceLayout);
  expect(renderer.applyStructuredLayout).toBe(applyStructuredLayout);
  expect(renderer.applyCommunityLayout).toBe(applyCommunityLayout);
  expect(renderer.applyDagreLayout).toBe(applyDagreLayout);
  expect(renderer.applyELKLayout).toBe(applyELKLayout);
});

it("places distinct node kinds in columns and pins them", () => {
  const { nodes, edges } = graph();
  expect(applyStructuredLayout(nodes, edges, dimensions)).toBe(nodes);
  expect(nodes).toMatchObject([
    { x: 160, y: 200, fx: 160, fy: 200 },
    { x: 480, y: 200, fx: 480, fy: 200 },
  ]);
});

it("applies the selected layer direction with Dagre and ELK", async () => {
  const dagre = graph();
  expect(applyDagreLayout(dagre.nodes, dagre.edges, dimensions, { rankdir: "LR" })).toBe(
    dagre.nodes
  );
  expect(dagre.nodes[0].x).toBeLessThan(dagre.nodes[1].x!);
  expect(dagre.nodes[0].fx).toBe(dagre.nodes[0].x);

  const elk = graph();
  expect(await applyELKLayout(elk.nodes, elk.edges, dimensions, { direction: "DOWN" })).toBe(
    elk.nodes
  );
  expect(elk.nodes[0].y).toBeLessThan(elk.nodes[1].y!);
  expect(elk.nodes[1].fy).toBe(elk.nodes[1].y);
});

it("releases pinned force nodes and passes the caller's link data to the distance function", () => {
  const { nodes, edges } = graph();
  nodes[0].fx = 40;
  nodes[0].fy = 70;
  const linkDistance = vi.fn(edge => (edge.kind === "requests" ? 75 : 250));
  const simulation = applyForceLayout(nodes, edges, dimensions, { linkDistance });

  try {
    simulation.stop().tick();
    expect(linkDistance).toHaveBeenCalledWith(edges[0], 0, edges);
    expect(nodes[0]).toMatchObject({ fx: null, fy: null });
    expect(Number.isFinite(nodes[0].x)).toBe(true);
  } finally {
    simulation.stop();
  }
});

it("groups connected nodes and pins the computed community layout", () => {
  const { nodes, edges } = graph();
  const simulation = applyCommunityLayout(nodes, edges, dimensions);
  simulation.stop();
  expect(nodes.map(node => [node.x, node.y, node.fx, node.fy])).toEqual([
    [245, 200, 245, 200],
    [395, 200, 395, 200],
  ]);
});
