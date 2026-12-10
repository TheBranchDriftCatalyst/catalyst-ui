import {
  StaticGraph,
  resolveView,
  type GraphEdge,
  type GraphNode,
} from "@/catalyst-ui/components/GraphTour";

const nodes: Record<string, GraphNode> = {
  repo: { id: "repo", kind: "Repo", name: "Repository", group: "demo" },
  app: { id: "app", kind: "App", name: "Example app", group: "demo" },
  db: { id: "db", kind: "Database", name: "PostgreSQL", group: "demo" },
};
const edges: GraphEdge[] = [
  { src: "app", dst: "repo", kind: "deployed-from" },
  { src: "app", dst: "db", kind: "owns-db" },
];
const resolved = resolveView({ nodes, edges }, {}, undefined, ["app"]);

export function StaticGraphDemo() {
  return (
    <>
      <StaticGraph
        resolved={resolved}
        className="block h-72 w-full rounded-lg border bg-background"
      />
      <p className="text-sm text-muted-foreground">
        Example app deploys from a repository and owns a PostgreSQL database.
      </p>
    </>
  );
}
