/**
 * MermaidFlowChartGraph Component
 * Converts Mermaid flowchart syntax to an interactive graph
 */

import React, { useEffect, useMemo, useState } from "react";
import { InteractiveGraph } from "../InteractiveGraph";
import { linkTopology } from "../../graph/topology";
import type { ForceGraphProps } from "../InteractiveGraph/types";
import { MermaidFlowChartGraphConfigurator, type ConfiguratorOptions } from "../../utils/mermaid";
import type { GraphConfig } from "../InteractiveGraph/config/types";

/**
 * Props for the MermaidFlowChartGraph component
 * @interface MermaidFlowChartGraphProps
 */
export interface MermaidFlowChartGraphProps {
  /** Path to .mmd file in public folder (e.g., "/mermaid/solar-system.mmd") */
  filename?: string;

  /** Raw Mermaid flowchart text */
  mermaidText?: string;

  /** Configurator options for customization */
  configuratorOptions?: ConfiguratorOptions;

  /** Pass-through props to ForceGraph */
  forceGraphProps?: Partial<Omit<ForceGraphProps, "data" | "config">>;

  /** Render the imported graph with a different renderer. */
  renderGraph?: (props: MermaidGraphRenderProps) => React.ReactNode;
}

export interface MermaidGraphRenderProps extends ForceGraphProps {
  config: GraphConfig<string, string>;
}

type MermaidFile = {
  filename: string;
  result: { text: string } | { error: string };
};

const defaultOptions: ConfiguratorOptions = {};

/**
 * MermaidFlowChartGraph
 *
 * Renders a Mermaid flowchart as an interactive force-directed graph.
 * Supports loading from file or raw text input.
 *
 * @example
 * ```tsx
 * // Load from file
 * <MermaidFlowChartGraph
 *   filename="/mermaid/solar-system.mmd"
 *   configuratorOptions={{
 *     title: "Solar Power System",
 *     colorStrategy: 'subgraph'
 *   }}
 * />
 *
 * // Use raw text
 * <MermaidFlowChartGraph
 *   mermaidText={`
 *     flowchart TB
 *       A[Start] --> B{Decision}
 *       B -->|Yes| C[End]
 *   `}
 * />
 * ```
 */
export const MermaidFlowChartGraph: React.FC<MermaidFlowChartGraphProps> = ({
  filename,
  mermaidText: rawMermaidText,
  configuratorOptions = defaultOptions,
  forceGraphProps,
  renderGraph,
}) => {
  const [file, setFile] = useState<MermaidFile>();

  useEffect(() => {
    setFile(undefined);
    if (!filename) return;

    const controller = new AbortController();
    const loadFile = async () => {
      try {
        const response = await fetch(filename, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`Failed to fetch ${filename}: ${response.statusText}`);
        }
        const text = await response.text();
        if (!controller.signal.aborted) setFile({ filename, result: { text } });
      } catch (error) {
        if (!controller.signal.aborted) {
          setFile({
            filename,
            result: { error: error instanceof Error ? error.message : "Unknown error" },
          });
        }
      }
    };

    void loadFile();
    return () => controller.abort();
  }, [filename]);

  const result = file?.filename === filename ? file?.result : undefined;
  const mermaidText = filename
    ? result && "text" in result
      ? result.text
      : undefined
    : rawMermaidText;
  const graph = useMemo(() => {
    if (!mermaidText) return undefined;

    try {
      const configurator = new MermaidFlowChartGraphConfigurator(mermaidText, configuratorOptions);
      return { config: configurator.generateConfig(), topology: configurator.generateTopology() };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Failed to parse Mermaid diagram" };
    }
  }, [mermaidText, configuratorOptions]);

  const usesCustomRenderer = Boolean(renderGraph);
  const linkedData = useMemo(
    () =>
      usesCustomRenderer && graph?.topology
        ? (linkTopology(graph.topology) as ForceGraphProps["data"])
        : undefined,
    [graph, usesCustomRenderer]
  );

  if (filename && !result) {
    return (
      <div
        className="flex items-center justify-center h-full min-h-[400px]"
        role="status"
        aria-live="polite"
      >
        <div className="text-foreground/60">Loading Mermaid diagram...</div>
      </div>
    );
  }

  const error = result && "error" in result ? result.error : graph?.error;
  if (error !== undefined) {
    return (
      <div
        className="flex items-center justify-center h-full min-h-[400px]"
        role="alert"
        aria-live="assertive"
      >
        <div className="text-destructive space-y-2">
          <div className="font-semibold">Error loading Mermaid diagram</div>
          <div className="text-sm">{error}</div>
        </div>
      </div>
    );
  }

  if (!graph || "error" in graph) {
    return (
      <div className="flex items-center justify-center h-full min-h-[400px]" role="status">
        <div className="text-foreground/60">
          No Mermaid diagram provided. Use `filename` or `mermaidText` prop.
        </div>
      </div>
    );
  }

  const props = { config: graph.config, ...forceGraphProps };
  if (renderGraph && linkedData) {
    return renderGraph({ ...props, data: linkedData });
  }
  return <InteractiveGraph {...props} topology={graph.topology} />;
};

export default MermaidFlowChartGraph;
