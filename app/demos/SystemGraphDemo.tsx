import { SystemGraph, type GraphData } from "@/catalyst-ui/components/SystemGraph";

const example: GraphData = {
  nodes: {
    repo: { id: "repo", kind: "Repo", name: "Example repository" },
    app: { id: "app", kind: "App", name: "Example app", namespace: "demo", group: "Demo" },
    db: { id: "db", kind: "Database", name: "PostgreSQL" },
  },
  edges: [
    { src: "app", dst: "repo", kind: "deployed-from" },
    { src: "app", dst: "db", kind: "owns-db" },
  ],
};

export function SystemGraphDemo() {
  return (
    <div className="h-[58dvh] min-h-96 overflow-hidden rounded-lg border">
      <SystemGraph data={example} storageKey="catalyst-ui.system-graph.example:views" />
    </div>
  );
}
