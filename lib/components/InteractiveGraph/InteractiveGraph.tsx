import React, { useState, useEffect, useCallback, useMemo } from "react";
import type { GraphData, NodeKind, EdgeKind } from "../ForceGraph/types";
import { linkTopology, type GraphTopology } from "../../graph/topology";
import Legend from "../ForceGraph/Legend";
import NodeDetails from "../ForceGraph/NodeDetails";
import ReactD3Graph from "../ForceGraph/ReactD3Graph";
import GraphHeader from "../ForceGraph/GraphHeader";
import GraphContentPanel from "../ForceGraph/GraphContentPanel";
import { GraphProvider } from "../ForceGraph/context/GraphContext";
import { useGraphState } from "../ForceGraph/hooks/useGraphState";
import { useGraphFilters } from "../ForceGraph/hooks/useGraphFilters";
import type { GraphConfig } from "../ForceGraph/config/types";

// Inner component that uses the context
const InteractiveGraphInner: React.FC<{
  data: GraphData;
  config: GraphConfig;
  storageKey?: string;
}> = ({ data, config, storageKey }) => {
  const {
    filteredData,
    hoveredNode,
    selectedNode,
    dimensions,
    setRawData,
    setHoveredNode,
    setSelectedNode,
    getNodeInfo,
  } = useGraphState();

  const { filters, toggleNodeVisibility, toggleEdgeVisibility, excludeNode } =
    useGraphFilters(config);
  const [activeTab, setActiveTab] = useState<"filters" | "layout" | null>(null);

  // Update raw data when props change
  useEffect(() => {
    if (data) {
      setRawData(data);
    }
  }, [data, setRawData]);

  // If no filtered data yet, show loading or use original data
  const displayData = filteredData || data;

  // Legacy setters for Legend component compatibility - memoized to prevent re-renders
  const setVisibleNodes = useCallback(
    (setter: React.SetStateAction<Record<string, boolean>>) => {
      if (typeof setter === "function") {
        const newVisibility = setter(filters.visibleNodes);
        Object.entries(newVisibility).forEach(([nodeKind, visible]) => {
          if (visible !== filters.visibleNodes[nodeKind as NodeKind]) {
            toggleNodeVisibility(nodeKind as NodeKind);
          }
        });
      } else {
        Object.entries(setter).forEach(([nodeKind, visible]) => {
          if (visible !== filters.visibleNodes[nodeKind as NodeKind]) {
            toggleNodeVisibility(nodeKind as NodeKind);
          }
        });
      }
    },
    [filters.visibleNodes, toggleNodeVisibility]
  );

  const setVisibleEdges = useCallback(
    (setter: React.SetStateAction<Record<string, boolean>>) => {
      if (typeof setter === "function") {
        const newVisibility = setter(filters.visibleEdges);
        Object.entries(newVisibility).forEach(([edgeKind, visible]) => {
          if (visible !== filters.visibleEdges[edgeKind as EdgeKind]) {
            toggleEdgeVisibility(edgeKind as EdgeKind);
          }
        });
      } else {
        Object.entries(setter).forEach(([edgeKind, visible]) => {
          if (visible !== filters.visibleEdges[edgeKind as EdgeKind]) {
            toggleEdgeVisibility(edgeKind as EdgeKind);
          }
        });
      }
    },
    [filters.visibleEdges, toggleEdgeVisibility]
  );

  // Wrapper for setSelectedNode - memoized to prevent re-renders
  // Since setSelectedNode from context only accepts string | null, not functions,
  // we handle the function case by getting current value manually
  const wrappedSetSelectedNode = useCallback<React.Dispatch<React.SetStateAction<string | null>>>(
    value => {
      if (typeof value === "function") {
        const fn = value as (prev: string | null) => string | null;
        const newValue = fn(selectedNode);
        setSelectedNode(newValue);
      } else {
        setSelectedNode(value);
      }
    },
    [setSelectedNode, selectedNode]
  );

  // Keyboard handling: Delete/Backspace to exclude selected node, Escape to clear selection
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!selectedNode) {
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        excludeNode(selectedNode);
        setSelectedNode(null);
      }
      if (e.key === "Escape") {
        setSelectedNode(null);
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedNode, excludeNode, setSelectedNode]);

  // Memoize dimensions to prevent ReactD3Graph re-renders
  // Reduce width by 384px (w-96) when side panel is open
  const graphDimensions = useMemo(
    () => ({
      width: activeTab ? dimensions.width - 384 : dimensions.width,
      height: dimensions.height - 64,
    }),
    [dimensions.width, dimensions.height, activeTab]
  );

  // Loading state. This early return has to sit below every hook above so the
  // hook order stays identical on the loading and loaded renders
  // (react-hooks/rules-of-hooks).
  if (!displayData) {
    return (
      <div className="w-full h-screen relative bg-background overflow-hidden flex items-center justify-center">
        <GraphHeader activeTab={activeTab} onTabChange={setActiveTab} />
        <div className="text-foreground text-lg mt-16">Loading graph data...</div>
      </div>
    );
  }

  const nodeSummary = `Graph contains ${Object.keys(displayData.nodes).length} nodes and ${displayData.edges.length} connections`;
  const interactionHint =
    "Use mouse to hover and click nodes. Keyboard: Delete/Backspace to exclude selected node, Escape to deselect";

  return (
    <div className="w-full h-screen relative bg-background overflow-hidden font-mono">
      <GraphHeader activeTab={activeTab} onTabChange={setActiveTab} />

      <div
        className="absolute top-16 left-0 right-0 bottom-0"
        role="img"
        aria-label={`Interactive force-directed graph visualization. ${nodeSummary}. ${interactionHint}.`}
      >
        {/* Visually hidden text description for screen readers */}
        <div className="sr-only">
          {nodeSummary}. {interactionHint}. Legend and node details available below the graph.
        </div>

        <ReactD3Graph
          data={displayData}
          dimensions={graphDimensions}
          visibleNodes={filters.visibleNodes}
          visibleEdges={filters.visibleEdges}
          setHoveredNode={setHoveredNode}
          setSelectedNode={wrappedSetSelectedNode}
          hoveredNode={hoveredNode}
          selectedNode={selectedNode}
          config={config}
          storageKey={storageKey}
        />
        {!activeTab && (
          <Legend
            visibleNodes={filters.visibleNodes}
            setVisibleNodes={setVisibleNodes}
            visibleEdges={filters.visibleEdges}
            setVisibleEdges={setVisibleEdges}
            storageKey={storageKey}
          />
        )}
        {!activeTab && <NodeDetails node={getNodeInfo(hoveredNode || selectedNode)} />}
      </div>

      <GraphContentPanel
        activeTab={activeTab}
        onClose={() => setActiveTab(null)}
        storageKey={storageKey}
      />
    </div>
  );
};

interface ConfiguredGraphProps {
  data: GraphData;
  config: GraphConfig;
  storageKey?: string;
}

/** Shared rendering surface for callers that already provide D3 node references. */
export function ConfiguredGraph({ data, config, storageKey }: ConfiguredGraphProps) {
  return (
    <GraphProvider key={storageKey} config={config} storageKey={storageKey}>
      <InteractiveGraphInner data={data} config={config} storageKey={storageKey} />
    </GraphProvider>
  );
}

export interface InteractiveGraphProps {
  topology: GraphTopology;
  config: GraphConfig;
  storageKey?: string;
}

/** Render an open-kind topology using the host's node and edge configuration. */
export function InteractiveGraph({ topology, config, storageKey }: InteractiveGraphProps) {
  // The renderer's legacy declarations use closed Docker kinds. Config supplies
  // the actual kind definitions for both Docker and arbitrary diagrams.
  const data = useMemo(() => linkTopology(topology) as GraphData, [topology]);
  return <ConfiguredGraph data={data} config={config} storageKey={storageKey} />;
}
