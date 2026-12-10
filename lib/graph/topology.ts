/** Open-kind topology for renderers that consume nodes and edges by ID. */
export interface TopologyNode {
  id: string;
  kind: string;
  name?: string;
  attributes?: Record<string, unknown>;
}

export interface TopologyEdge {
  src: string;
  dst: string;
  kind: string;
  attributes?: Record<string, unknown>;
}

export interface GraphTopology {
  nodes: Record<string, TopologyNode>;
  edges: TopologyEdge[];
}

/** Add endpoint objects for layouts and renderers that use D3 link data. */
export function linkTopology({ nodes, edges }: GraphTopology) {
  return {
    nodes,
    edges: edges.map(edge => ({
      ...edge,
      source: nodes[edge.src],
      target: nodes[edge.dst],
    })),
  };
}
