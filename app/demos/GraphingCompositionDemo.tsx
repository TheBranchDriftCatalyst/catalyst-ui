import { useState } from "react";
import { Readout } from "@/catalyst-ui/components/Readout";
import { SectionHead } from "@/catalyst-ui/components/SectionHead";
import { Button } from "@/catalyst-ui/ui/button";
import {
  Consequences,
  inspectStop,
  OpsEditor,
  opsForStop,
  StaticGraph,
  StopOverview,
  resolveView,
  type StopOverrides,
} from "@/catalyst-ui/components/GraphTour";
import { base, graph, stops } from "./graphingExample";
import { TourViewport } from "./GraphTourDemo";

export function GraphingCompositionDemo() {
  const [current, setCurrent] = useState(0);
  const [local, setLocal] = useState(0.8);
  const [overrides, setOverrides] = useState<StopOverrides>({});
  const stop = stops[current];
  const ops = opsForStop(overrides, stop);
  const report = inspectStop(stop, base, ops, graph);
  const resolved = resolveView(graph, base, ops, stop.scopeSeeds);

  function pick(index: number) {
    setCurrent(index);
    setLocal(0.8);
  }

  return (
    <div className="space-y-5">
      <div className="graphing-summary flex flex-wrap items-center justify-between gap-3">
        <SectionHead n={String(current + 1).padStart(2, "0")}>{stop.title}</SectionHead>
        <Readout
          label="Tour stop"
          value={`${current + 1} / ${stops.length}`}
          status="ready"
          detail={stop.at === "all" ? "Entire topology" : "Focused view"}
        />
      </div>
      <TourViewport current={current} local={local} overrides={overrides} showNodeDetails />

      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="outline"
          size="sm"
          disabled={current === 0}
          onClick={() => pick(current - 1)}
        >
          Previous stop
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={current === stops.length - 1}
          onClick={() => pick(current + 1)}
        >
          Next stop
        </Button>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Stop progress
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={local}
            onChange={event => setLocal(event.target.valueAsNumber)}
          />
        </label>
      </div>

      <div className="graphing-controls grid gap-4 lg:grid-cols-2">
        <div className="min-w-0 space-y-3">
          <StopOverview
            stops={stops}
            graph={graph}
            base={base}
            overrides={overrides}
            current={current}
            onPick={pick}
          />
          <Consequences report={report} />
        </div>
        <div className="min-w-0 space-y-3">
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer font-semibold">Edit stop rules</summary>
            <div className="mt-3 max-h-80 overflow-auto">
              <OpsEditor
                stop={stop}
                graph={graph}
                base={base}
                ops={ops}
                overridden={current in overrides}
                onOps={next => setOverrides(previous => ({ ...previous, [current]: next }))}
                onRevert={() =>
                  setOverrides(previous =>
                    Object.fromEntries(
                      Object.entries(previous).filter(([index]) => Number(index) !== current)
                    )
                  )
                }
              />
            </div>
          </details>
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer font-semibold">Static preview of this stop</summary>
            <StaticGraph
              resolved={resolved}
              className="mt-3 block h-52 w-full rounded border bg-background"
            />
          </details>
        </div>
      </div>
    </div>
  );
}
