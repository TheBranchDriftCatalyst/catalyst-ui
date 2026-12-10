import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MermaidFlowChartGraph, type MermaidGraphRenderProps } from "./MermaidFlowChartGraph";

const interactiveRenderer = vi.hoisted(() => vi.fn());
vi.mock("../InteractiveGraph", () => ({
  InteractiveGraph: (props: import("../InteractiveGraph").InteractiveGraphProps) => {
    interactiveRenderer(props);
    return <div>{props.topology.nodes.A?.name}</div>;
  },
}));

afterEach(() => {
  interactiveRenderer.mockClear();
  vi.unstubAllGlobals();
});

describe("MermaidFlowChartGraph", () => {
  it("renders inline Mermaid through InteractiveGraph by default and clears removed input", () => {
    const fetchFile = vi.fn();
    vi.stubGlobal("fetch", fetchFile);
    const { rerender } = render(
      <MermaidFlowChartGraph mermaidText={"flowchart LR\nA[Source]\nB[Sink]\nA --> B"} />
    );

    expect(screen.getByText("Source")).toBeInTheDocument();
    expect(interactiveRenderer).toHaveBeenCalledWith(
      expect.objectContaining({
        topology: expect.objectContaining({
          edges: [expect.objectContaining({ src: "A", dst: "B" })],
        }),
      })
    );
    const [edge] = interactiveRenderer.mock.lastCall?.[0].topology.edges ?? [];
    expect(edge).not.toHaveProperty("source");
    expect(edge).not.toHaveProperty("target");
    expect(fetchFile).not.toHaveBeenCalled();

    rerender(<MermaidFlowChartGraph />);
    expect(screen.getByRole("status")).toHaveTextContent("No Mermaid diagram provided");
    expect(screen.queryByText("Source")).toBeNull();
  });

  it("passes imported kinds, attributes, style overrides, and the storage key to a renderer", () => {
    const renderGraph = vi.fn(({ data }: MermaidGraphRenderProps) => (
      <div>{data.nodes.B.name}</div>
    ));
    render(
      <MermaidFlowChartGraph
        mermaidText={'flowchart LR\nA[Source]\nB{Decision}\nA -->|"Approved"| B'}
        configuratorOptions={{
          title: "Workflow",
          nodeTypeOverrides: { decision: { color: "#123456" } },
        }}
        forceGraphProps={{ storageKey: "workflow-v1" }}
        renderGraph={renderGraph}
      />
    );

    expect(screen.getByText("Decision")).toBeInTheDocument();
    expect(interactiveRenderer).not.toHaveBeenCalled();
    expect(renderGraph).toHaveBeenCalledWith(
      expect.objectContaining({
        storageKey: "workflow-v1",
        config: expect.objectContaining({
          title: "Workflow",
          nodeTypes: expect.objectContaining({
            decision: expect.objectContaining({ color: "#123456" }),
          }),
        }),
        data: {
          nodes: expect.objectContaining({
            B: expect.objectContaining({
              id: "B",
              kind: "decision",
              attributes: { shape: "diamond" },
            }),
          }),
          edges: [
            expect.objectContaining({
              src: "A",
              dst: "B",
              attributes: expect.objectContaining({ label: "Approved" }),
            }),
          ],
        },
      })
    );
  });

  it("keeps the latest file when a prior request completes late and gives filenames precedence", async () => {
    let resolveOldFile!: (response: Response) => void;
    const oldFile = new Promise<Response>(resolve => {
      resolveOldFile = resolve;
    });
    const fetchFile = vi
      .fn()
      .mockReturnValueOnce(oldFile)
      .mockResolvedValueOnce(new Response("flowchart LR\nA[Current file]"));
    vi.stubGlobal("fetch", fetchFile);
    const { rerender } = render(<MermaidFlowChartGraph filename="/old.mmd" />);

    expect(screen.getByRole("status")).toHaveTextContent("Loading Mermaid diagram");
    rerender(
      <MermaidFlowChartGraph filename="/current.mmd" mermaidText={"flowchart LR\nA[Inline]"} />
    );
    expect(await screen.findByText("Current file")).toBeInTheDocument();
    expect(fetchFile.mock.calls[0][1].signal.aborted).toBe(true);

    await act(async () => resolveOldFile(new Response("flowchart LR\nA[Old file]")));
    expect(screen.queryByText("Old file")).toBeNull();
    expect(screen.getByText("Current file")).toBeInTheDocument();

    rerender(
      <MermaidFlowChartGraph filename="/current.mmd" mermaidText={"flowchart LR\nA[New inline]"} />
    );
    expect(fetchFile).toHaveBeenCalledTimes(2);
    rerender(<MermaidFlowChartGraph mermaidText={"flowchart LR\nA[New inline]"} />);
    expect(screen.getByText("New inline")).toBeInTheDocument();
  });

  it("shows file errors and recovers when the source changes", async () => {
    const fetchFile = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404, statusText: "Not Found" }))
      .mockResolvedValueOnce(new Response(""));
    vi.stubGlobal("fetch", fetchFile);
    const { rerender } = render(<MermaidFlowChartGraph filename="/missing.mmd" />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Failed to fetch /missing.mmd: Not Found"
    );
    rerender(<MermaidFlowChartGraph filename="/empty.mmd" />);
    expect(await screen.findByText(/No Mermaid diagram provided/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
