// SystemGraph — public exports.
//
// A reusable layered cluster-topology graph (Repo -> App -> Database), ported
// from the standalone system-graph D3 app. The React component is the primary
// entry point; the imperative engine + template are exported for advanced use.

export { default as SystemGraph } from "./SystemGraph";
export { createSystemGraphEngine } from "./engine";
export { buildTemplate } from "./template";

export type {
  NodeKind,
  EdgeKind,
  GraphNode,
  GraphNodeAttrs,
  GraphEdge,
  GraphMeta,
  GraphData,
  GraphIcons,
  GraphSchema,
  SystemGraphConfig,
  SystemGraphProps,
  SystemGraphEngineOptions,
  SystemGraphEngineHandle,
} from "./types";

// Fixtures (the real cluster snapshot) are intentionally NOT exported here to
// keep them out of the library bundle — import them directly from
// "./fixtures/clusterGraph" / "./fixtures/clusterIcons" when needed (e.g. tests
// or stories).
