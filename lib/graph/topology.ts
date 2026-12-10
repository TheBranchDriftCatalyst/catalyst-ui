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
