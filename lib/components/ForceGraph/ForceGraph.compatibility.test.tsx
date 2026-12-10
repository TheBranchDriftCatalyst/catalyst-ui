import { fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { MermaidFlowChartGraph } from "../MermaidForceGraph";
import { ForceGraph } from ".";

const storageKey = "forcegraph-compatibility";
const mermaidText = 'flowchart LR\nA[Source]\nB{Approval}\nA -->|"Approved"| B';
const configuratorOptions = {
  nodeTypeOverrides: {
    decision: {
      renderer: () => <text>Custom approval node</text>,
    },
  },
};

function renderGraph() {
  return render(
    <MermaidFlowChartGraph
      mermaidText={mermaidText}
      configuratorOptions={configuratorOptions}
      forceGraphProps={{ storageKey }}
      renderGraph={props => <ForceGraph {...props} />}
    />
  );
}

// jsdom omits the animated dimensions D3 uses to calculate its zoom extent.
const svgDimensions = ["width", "height"] as const;
beforeAll(() => {
  for (const name of svgDimensions) {
    Object.defineProperty(SVGSVGElement.prototype, name, {
      configurable: true,
      get(this: SVGSVGElement) {
        return { baseVal: { value: Number(this.getAttribute(name)) } };
      },
    });
  }
});

afterAll(() => {
  for (const name of svgDimensions) Reflect.deleteProperty(SVGSVGElement.prototype, name);
});

afterEach(() => localStorage.removeItem(storageKey));

it("renders a custom kind, opens its details, and persists keyboard exclusion across mounts", async () => {
  const { unmount } = renderGraph();
  fireEvent.click(screen.getByText("Custom approval node"));
  expect(await screen.findByRole("heading", { name: "Node Details" })).toBeInTheDocument();
  expect(screen.getByTitle("Approval")).toBeInTheDocument();

  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("heading", { name: "Node Details" })).toBeNull();
  expect(screen.getByText("Custom approval node")).toBeInTheDocument();

  fireEvent.click(screen.getByText("Custom approval node"));
  fireEvent.keyDown(window, { key: "Delete" });
  expect(screen.queryByText("Custom approval node")).toBeNull();
  expect(screen.getByRole("img")).toHaveAccessibleName(/1 nodes and 0 connections/);

  unmount();
  renderGraph();
  expect(screen.queryByText("Custom approval node")).toBeNull();
  expect(screen.getByRole("img")).toHaveAccessibleName(/1 nodes and 0 connections/);
});

it("provides the layout selector and orthogonal edge control", () => {
  renderGraph();
  fireEvent.click(screen.getByRole("button", { name: "📐 Layout" }));
  const layout = screen.getByDisplayValue("Force-Directed");
  expect([...layout.querySelectorAll("option")].map(option => option.value)).toEqual([
    "force",
    "structured",
    "community",
    "dagre",
    "elk",
  ]);
  fireEvent.change(layout, { target: { value: "structured" } });
  expect(layout).toHaveValue("structured");

  const orthogonalEdges = screen.getByRole("checkbox", { name: "Orthogonal Edges" });
  fireEvent.click(orthogonalEdges);
  expect(orthogonalEdges).toBeChecked();
});

it("merges new custom kind defaults into older saved filters and resets custom visibility", () => {
  localStorage.setItem(storageKey, JSON.stringify({ visibleNodes: { container: false } }));
  renderGraph();
  const graph = screen.getByRole("img");
  expect(graph).toHaveAccessibleName(/2 nodes and 1 connections/);
  fireEvent.click(screen.getByRole("button", { name: "⚙️ Filters" }));

  fireEvent.click(screen.getByRole("button", { name: "Decision" }));
  expect(graph).toHaveAccessibleName(/1 nodes and 0 connections/);

  fireEvent.click(screen.getByRole("button", { name: /clear saved filters/i }));
  expect(graph).toHaveAccessibleName(/2 nodes and 1 connections/);
});
