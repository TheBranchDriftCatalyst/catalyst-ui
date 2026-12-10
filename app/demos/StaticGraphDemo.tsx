import { StaticGraph, resolveView } from "@/catalyst-ui/components/GraphTour";
import { base, graph } from "./graphingExample";

const resolved = resolveView(graph, base, undefined, ["app"]);

export function StaticGraphDemo() {
  return (
    <StaticGraph
      resolved={resolved}
      className="block h-48 w-full rounded-lg border bg-background"
    />
  );
}
