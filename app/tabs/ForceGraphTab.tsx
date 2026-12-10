import { SystemGraph, type GraphData } from "@/catalyst-ui/components/SystemGraph";

// Keep the existing tab key so bookmarked /catalyst/forcegraph URLs still work.
export const TAB_LABEL = "System Graph";

const example: GraphData = {
  nodes: {
    repo: { id: "repo", kind: "Repo", name: "Example repository" },
    app: { id: "app", kind: "App", name: "Example app" },
    db: { id: "db", kind: "Database", name: "PostgreSQL" },
  },
  edges: [
    { src: "app", dst: "repo", kind: "deployed-from" },
    { src: "app", dst: "db", kind: "owns-db" },
  ],
};

export function ForceGraphTab() {
  return (
    <section aria-labelledby="system-graph-title" className="space-y-4">
      <h1 id="system-graph-title" className="text-2xl font-semibold">
        System Graph
      </h1>
      <div className="h-[65dvh] min-h-96 overflow-hidden rounded-lg border">
        <SystemGraph data={example} storageKey="catalyst-ui.system-graph.example:views" />
      </div>
    </section>
  );
}
