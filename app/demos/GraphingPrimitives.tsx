import { useState } from "react";
import { GraphNodeCard } from "@/catalyst-ui/components/GraphNodeCard";
import { Readout } from "@/catalyst-ui/components/Readout";
import { SectionHead } from "@/catalyst-ui/components/SectionHead";
import {
  Consequences,
  edgeHitId,
  GraphCanvas,
  HUE,
  inspectStop,
  OpsEditor,
  StopOverview,
  type GraphCanvasFrame,
  type StopOverrides,
} from "@/catalyst-ui/components/GraphTour";
import { base, graph, nodeCardModel, stops } from "./graphingExample";

const frame: GraphCanvasFrame = ({ W, H }) => ({
  alpha: 1,
  scene: {
    nodes: [graph.nodes.app, graph.nodes.worker].map((node, i) => ({
      id: node.id,
      label: node.name,
      sx: W * (i === 0 ? 0.17 : 0.53),
      sy: H * (i === 0 ? 0.36 : 0.64),
      k: 1,
      z: 0,
      c: HUE(node.kind),
      r: 6,
      m: 1,
      gi: -1,
      sg: -1,
      dock: { t: 0, to: null },
    })),
    groups: [],
    groupEdges: [],
    edges: [{ a: 0, b: 1, id: edgeHitId(graph.edges[2]), fold: 1 }],
    active: -1,
    fenced: false,
    unfold: 0,
    focus: 0,
    cardT: 1,
    gScale: 0.75,
    time: null,
    chips: new Map(),
    cardReserve: 0,
  },
});

export function GraphCanvasDemo() {
  const [hovered, setHovered] = useState<string | null>(null);
  return (
    <>
      <GraphCanvas
        className="block h-40 w-full rounded-lg border bg-background"
        frame={frame}
        pointerOn="element"
        onHover={setHovered}
      />
      <p className="mt-2 min-h-5 text-sm text-muted-foreground">
        {hovered
          ? (graph.nodes[hovered]?.name ?? "Dependency link")
          : "Hover a node or the line to inspect it."}
      </p>
    </>
  );
}

export function GraphNodeCardDemo() {
  const [id, setId] = useState("app");
  return (
    <div className="graphing-node-details space-y-3">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Node
        <select
          aria-label="Select example node"
          value={id}
          onChange={event => setId(event.target.value)}
          className="max-w-full rounded border bg-background p-1.5"
        >
          {Object.values(graph.nodes).map(node => (
            <option key={node.id} value={node.id}>
              {node.name}
            </option>
          ))}
        </select>
      </label>
      <GraphNodeCard model={nodeCardModel(id)} />
    </div>
  );
}

export function OpsEditorDemo() {
  const [overrides, setOverrides] = useState<StopOverrides>({});
  const stop = stops[0];
  return (
    <div className="graphing-controls max-h-80 overflow-auto">
      <OpsEditor
        stop={stop}
        graph={graph}
        base={base}
        ops={overrides[0]}
        overridden={0 in overrides}
        onOps={ops => setOverrides({ 0: ops })}
        onRevert={() => setOverrides({})}
      />
    </div>
  );
}

export function ConsequencesDemo() {
  const [fold, setFold] = useState(false);
  const ops = fold ? { absorb: ["Database" as const], scope: "all" as const } : undefined;
  return (
    <div className="graphing-controls space-y-3">
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={fold} onChange={event => setFold(event.target.checked)} />
        Fold the database into its owner
      </label>
      <Consequences report={inspectStop(stops[0], base, ops, graph)} />
    </div>
  );
}

export function StopOverviewDemo() {
  const [current, setCurrent] = useState(0);
  return (
    <div className="graphing-controls space-y-2">
      <StopOverview
        stops={stops}
        graph={graph}
        base={base}
        overrides={{}}
        current={current}
        onPick={setCurrent}
      />
      <p className="text-sm text-muted-foreground">Selected stop: {stops[current].title}</p>
    </div>
  );
}

export function SectionHeadDemo() {
  return (
    <div className="graphing-summary rounded-lg border bg-background p-4">
      <SectionHead n="01">Order processing</SectionHead>
    </div>
  );
}

export function ReadoutDemo() {
  return (
    <div className="graphing-summary rounded-lg border bg-background p-4">
      <Readout
        label="Topology"
        value={Object.keys(graph.nodes).length}
        status="ready"
        detail="nodes in this example"
      />
    </div>
  );
}
