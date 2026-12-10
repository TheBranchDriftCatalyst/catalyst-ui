import {
  compileTour,
  type Graph,
  type GraphOps,
  type PlanTiming,
} from "@/catalyst-ui/components/GraphTour";
import type { GraphNodeCardModel } from "@/catalyst-ui/components/GraphNodeCard";

export const graph: Graph = {
  nodes: {
    repo: { id: "repo", kind: "Repo", name: "Release repo", group: "delivery" },
    app: { id: "app", kind: "App", name: "Storefront", group: "store" },
    worker: { id: "worker", kind: "App", name: "Order worker", group: "store" },
    db: { id: "db", kind: "Database", name: "Orders DB", group: "data", engine: "postgres" },
  },
  edges: [
    { src: "app", dst: "repo", kind: "deployed-from" },
    { src: "worker", dst: "repo", kind: "deployed-from" },
    { src: "app", dst: "worker", kind: "depends-on" },
    { src: "worker", dst: "db", kind: "owns-db" },
  ],
};

export const base: GraphOps = {};

export const { stops } = compileTour(
  {
    id: "order-processing",
    camera: { zoom: 1, anchor: [0.5, 0.5] },
    stops: [
      { at: "all", title: "Order processing", beat: "Follow a change from source to storage." },
      {
        at: "ns:store",
        as: "expanded",
        title: "Storefront and worker",
        beat: "The storefront hands orders to a worker.",
      },
      {
        at: "node:db",
        as: "expanded",
        title: "Order storage",
        beat: "The worker persists orders in PostgreSQL.",
      },
    ],
  },
  graph
);

export const timing: PlanTiming = {
  bloomStart: 0,
  bloomEnd: 0.12,
  groupSpan: 0.1,
  exitStart: 1,
  exitRise: 0,
  exitScale: 1,
  stageVh: 1,
  tourStart: 0.15,
  tourEnd: 0.95,
  travelFrac: 0.35,
  focusZoom: 1.3,
  vhPerWeight: 0.5,
};

const descriptions: Record<string, string> = {
  repo: "Stores the deployment definitions for the storefront and worker.",
  app: "Accepts new orders and hands them to the order worker.",
  worker: "Processes new orders and writes them to PostgreSQL.",
  db: "Stores the orders processed by the worker.",
};

export function nodeCardModel(id: string): GraphNodeCardModel {
  const node = graph.nodes[id];
  return {
    node,
    connections: graph.edges.filter(edge => edge.src === id || edge.dst === id).length,
    siblings: Object.values(graph.nodes).filter(
      other => other.id !== id && other.group === node.group
    ).length,
    descriptor: { description: descriptions[id] },
  };
}
