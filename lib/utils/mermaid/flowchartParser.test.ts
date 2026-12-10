import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BasicFlowchart,
  DecisionTree,
  NetworkDiagram,
  ProcessFlow,
  WithCustomColors,
} from "../../components/MermaidForceGraph/MermaidFlowChartGraph.stories";
import { MermaidFlowChartGraphConfigurator } from "./flowchartToGraphConfig";
import { parseFlowchart } from "./flowchartParser";

describe("Mermaid stories", () => {
  it.each([
    ["Basic Flowchart", BasicFlowchart, 5, 5],
    ["Decision Tree", DecisionTree, 10, 12],
    ["Network Diagram", NetworkDiagram, 10, 14],
    ["Process Flow", ProcessFlow, 6, 6],
    ["With Custom Colors", WithCustomColors, 4, 3],
  ] as const)("%s imports every node and edge", (_name, story, nodeCount, edgeCount) => {
    const { mermaidText = "", configuratorOptions } = story.args ?? {};
    const configurator = new MermaidFlowChartGraphConfigurator(mermaidText, configuratorOptions);
    const { nodes, edges } = configurator.generateData();
    const topology = configurator.generateTopology();

    expect(Object.keys(nodes)).toHaveLength(nodeCount);
    expect(edges).toHaveLength(edgeCount);
    expect(topology.nodes).toEqual(nodes);
    expect(topology.edges).toEqual(edges.map(({ source, target, ...edge }) => edge));
    expect(topology.edges.every(edge => !("source" in edge) && !("target" in edge))).toBe(true);
    for (const { src, dst, source, target } of edges) {
      expect(source).toBe(nodes[src]);
      expect(target).toBe(nodes[dst]);
    }
  });

  it("preserves inline labels, shapes, edge labels and group membership from Process Flow", () => {
    const { nodes, edges, subgraphs } = parseFlowchart(ProcessFlow.args?.mermaidText ?? "");

    expect(nodes).toContainEqual(
      expect.objectContaining({
        id: "B",
        label: "Database",
        shape: "database",
        subgraph: "input_stage",
      })
    );
    expect(nodes).toContainEqual(
      expect.objectContaining({
        id: "F",
        label: "API Response",
        shape: "stadium",
        subgraph: "output_stage",
      })
    );
    expect(edges).toContainEqual(expect.objectContaining({ src: "C", dst: "D", label: "Yes" }));
    expect(subgraphs.map(group => group.nodeIds)).toEqual([["A", "B"], ["C", "D", "E"], ["F"]]);
  });

  it("preserves the solar diagram's forward declarations and dotted links", () => {
    const contents = readFileSync("public/mermaid/solar-system.mmd", "utf8");
    const { edges, nodes, subgraphs } = parseFlowchart(contents);

    expect(nodes).toHaveLength(26);
    expect(edges).toHaveLength(25);
    expect(nodes.find(node => node.id === "LynxDistributor")).toMatchObject({
      label: expect.stringContaining("Victron Lynx Distributor Busbar"),
      subgraph: "main_battery_bank",
    });
    expect(subgraphs.find(group => group.id === "alternator_input")?.nodeIds).not.toContain(
      "LynxDistributor"
    );
    expect(edges).toContainEqual(
      expect.objectContaining({
        src: "VBUS",
        dst: "Multi",
        label: "CAN",
        type: "dotted",
      })
    );
  });
});

it("keeps compact chains, old dotted arrows, and independent edges on one line", () => {
  const { nodes, edges } = parseFlowchart(
    'flowchart LR\nplant-a[One --> Two]-->|Label|B{Choice}<-->C[End]; C .-> "Old label" D'
  );

  expect(nodes).toEqual([
    expect.objectContaining({ id: "plant-a", label: "One --> Two" }),
    expect.objectContaining({ id: "B", label: "Choice" }),
    expect.objectContaining({ id: "C", label: "End" }),
    expect.objectContaining({ id: "D", label: "D" }),
  ]);
  expect(edges).toEqual([
    { src: "plant-a", dst: "B", type: "solid", label: "Label", bidirectional: false },
    { src: "B", dst: "C", type: "solid", label: undefined, bidirectional: true },
    { src: "C", dst: "D", type: "dotted", label: "Old label", bidirectional: false },
  ]);
});
