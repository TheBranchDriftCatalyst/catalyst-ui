import type { ForceGraphProps } from "./types";
import { DockerGraphConfig } from "./config/DockerGraphConfig";
import { ConfiguredGraph } from "../InteractiveGraph/InteractiveGraph";

export default function ForceGraph({
  data,
  config = DockerGraphConfig,
  storageKey,
}: ForceGraphProps) {
  return <ConfiguredGraph data={data} config={config} storageKey={storageKey} />;
}

export { GraphProvider } from "./context/GraphContext";
export { useGraphState } from "./hooks/useGraphState";
export { useGraphFilters } from "./hooks/useGraphFilters";
