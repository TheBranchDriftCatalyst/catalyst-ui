import { describe, expect, it } from "vitest";
import { coalesceBuckets } from "../../graph/operations";
import { compileTour, playheadAt, type Tour } from "./tourModel";
import { resolveView } from "./graphOps";
import type { GraphEdge, GraphNode } from "./graphModel";
import { createTourState } from "./tourState";

const nodes: Record<string, GraphNode> = {
  app: { id: "app", kind: "App", name: "App", group: "work" },
  one: { id: "one", kind: "Volume", name: "One", group: "work" },
  two: { id: "two", kind: "Volume", name: "Two", group: "work" },
};

describe("shared graph operations", () => {
  it("groups in encounter order and keeps singleton policy at the caller", () => {
    const entries = ["ca", "aa", "cb", "ba"];
    expect([...coalesceBuckets(entries, value => value[0])]).toEqual([
      ["c", ["ca", "cb"]],
      ["a", ["aa"]],
      ["b", ["ba"]],
    ]);
  });

  it.each([
    [
      { src: "app", dst: "one" },
      { src: "app", dst: "two" },
    ],
    [
      { src: "one", dst: "app" },
      { src: "two", dst: "app" },
    ],
  ])("docks the same volumes in either edge direction", (...ends) => {
    const edges = ends.map(edge => ({ ...edge, kind: "owns-volume" as const }));
    const resolved = resolveView({ nodes, edges }, { absorb: ["Volume"] }, undefined, ["app"]);
    expect(resolved.dock.get("one")).toEqual({ docked: true, dockedTo: "app" });
    expect(resolved.dock.get("two")).toEqual({ docked: true, dockedTo: "app" });
  });

  it("remaps seeds and edges through rollups", () => {
    const edges: GraphEdge[] = ["one", "two"].map(dst => ({
      src: "app",
      dst,
      kind: "owns-volume",
    }));
    const view = resolveView({ nodes, edges }, {}, { coalesce: { Volume: "all" } }, ["one"]);
    expect(view.seeds).toEqual(["coalesce:Volume:all"]);
    expect(view.view.edges).toEqual([
      { src: "app", dst: "coalesce:Volume:all", kind: "owns-volume" },
    ]);
  });
});

it("compiles weighted stops against the supplied graph", () => {
  const tour: Tour = {
    id: "example",
    camera: { zoom: 1, anchor: [0.5, 0.5] },
    stops: [{ at: "ns:work", weight: 3 }, { at: "ns:missing" }, { at: "aside" }],
  };
  const { stops, dropped } = compileTour(tour, { nodes });
  expect(dropped).toEqual(["ns:missing"]);
  expect(stops.map(stop => [stop.authoredIndex, stop.t0, stop.t1])).toEqual([
    [0, 0, 0.75],
    [2, 0.75, 1],
  ]);
  expect(playheadAt(stops, 0.75, 0.3)?.stop.aside).toBe(true);
});

it("keeps independent tour instances and stable snapshots during time-only updates", () => {
  const a = createTourState();
  const b = createTourState();
  const initial = a.tourStateNow();
  a.setTourTime(0.5);
  expect(a.tourStateNow()).toBe(initial);
  expect(b.tourTimeNow()).toBe(0);
  a.setTourState({ stop: 1 });
  expect(b.tourStateNow().stop).toBe(-1);
});
