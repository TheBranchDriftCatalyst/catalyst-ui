import { useRef, useState } from "react";
import { GraphNodeCard } from "@/catalyst-ui/components/GraphNodeCard";
import {
  dollyOf,
  GraphTour,
  restingPlayhead,
  type StopOverrides,
} from "@/catalyst-ui/components/GraphTour";
import { base, graph, nodeCardModel, stops, timing } from "./graphingExample";

const restPlayhead = restingPlayhead(stops);

export function TourViewport({
  current,
  local,
  overrides,
  showNodeDetails = false,
}: {
  current: number;
  local: number;
  overrides?: StopOverrides;
  showNodeDetails?: boolean;
}) {
  const stage = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={stage}
      className="graphing-stage graphing-node-details relative h-80 overflow-hidden rounded-lg border bg-background"
    >
      <GraphTour
        graph={graph}
        stops={stops}
        timing={timing}
        stageRef={stage}
        base={base}
        restPlayhead={restPlayhead}
        playhead={dollyOf(stops, timing, { stop: current, local })}
        opsByStop={overrides}
        renderNodeCard={
          showNodeDetails
            ? (id, cardRef) =>
                graph.nodes[id] ? (
                  <GraphNodeCard model={nodeCardModel(id)} cardRef={cardRef} />
                ) : null
            : undefined
        }
      />
    </div>
  );
}

export function GraphTourDemo() {
  const [current, setCurrent] = useState(0);
  return (
    <div className="space-y-3">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Tour stop
        <select
          value={current}
          onChange={event => setCurrent(Number(event.target.value))}
          className="max-w-full rounded border bg-background p-1.5"
        >
          {stops.map((stop, index) => (
            <option value={index} key={stop.at}>
              {stop.title}
            </option>
          ))}
        </select>
      </label>
      <TourViewport current={current} local={0.8} />
    </div>
  );
}
