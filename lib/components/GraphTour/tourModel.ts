import type { GraphOps } from "./graphOps";
import type { GraphNode } from "./graphModel";

export type TourTarget = `ns:${string}` | `node:${string}` | "all" | "aside";
export type ExpandMode = "fenced" | "expanded" | "collapsed";

export interface CameraSpec {
  /** Multiplier on the computed group zoom. >1 pushes in further. */
  zoom?: number;
  /** Where the target sits in the frame, 0..1 of the usable box. Off centre
   *  by default so the card has a side to occupy. */
  anchor?: [number, number];
}

export interface TourStop {
  /** What to fly to. */
  at: TourTarget;
  /** How the target renders on arrival. Default "fenced". */
  as?: ExpandMode;
  /** Card title. Defaults to the namespace name. */
  title?: string;
  /** Project slug — links the card to /projects/:slug, and is the fallback
   *  key for finding the manifest when it differs from the namespace. */
  slug?: string;
  /** Shown while the camera TRAVELS here. The connective tissue: this is
   *  what turns a list of projects into a route through one system. */
  bridge?: string;
  /** Shown while the camera HOLDS here. What this is, in the site's voice —
   *  distinct from the repo's own description, which is rendered separately
   *  and never rewritten. */
  beat?: string;
  /** Relative share of the scroll. 1 is baseline; 1.5 holds half again as
   *  long. Give a dense stop room, hurry a simple one. Because the stage's
   *  height derives from the TOTAL weight, raising this lengthens the page
   *  rather than stealing scroll from its neighbours. */
  weight?: number;
  /** Share of THIS stop spent travelling, overriding `PlanTiming.travelFrac`.
   *  Weight buys a stop more scroll; this decides how that scroll splits
   *  between getting there and sitting still. A stop on the far side of the
   *  field wants a long travel, a stop with a dense card wants a long hold,
   *  and one global number cannot be both. 0..1. */
  travelFrac?: number;
  /** What this stop does to the GRAPH, as opposed to the camera — which
   *  satellites fold into their owner's card and which stand out as nodes.
   *  Scoped to this stop's target subtree unless it says `scope: "all"`, so
   *  arriving somewhere opens that place and leaves the rest of the field
   *  where it was. Merged over `Tour.ops`; declare only what differs. */
  ops?: GraphOps;
  /** Per-stop camera override. */
  camera?: CameraSpec;
}

export interface Tour {
  id: string;
  /** Defaults for every stop that does not override them. */
  camera: Required<CameraSpec>;
  /** Viewport-heights of scroll per unit of weight — the tour's overall PACE,
   *  overriding `PlanTiming.vhPerWeight`. Raising it makes the whole sequence
   *  longer and therefore slower per screen of movement, without touching the
   *  balance between stops. This is the knob to reach for when the tour feels
   *  hurried; `weight` is the one for when a single stop does. */
  vhPerWeight?: number;
  /** The graph's resting shape — what is docked when no stop says otherwise.
   *  Most stops should inherit this unchanged: a graph that rearranges itself
   *  at every stop reads as churn rather than as a tour. */
  ops?: GraphOps;
  /** Which arrangement to place the field in. See `lib/layouts.ts` for the
   *  registry; an unknown name warns and falls back rather than failing. */
  layout?: string;
  stops: TourStop[];
}

export interface CompiledStop extends Omit<TourStop, "travelFrac"> {
  index: number;
  /** Position in the AUTHORED `Tour.stops` array, which is NOT `index`
   *  whenever the facade has dropped a stop.
   *
   *  Carried because the configurator edits by compiled index and the export
   *  has to write back into the authored array. Against live data one stop
   *  drops, so from that point on the two indices differ by one — and an
   *  export that used `index` would silently write a tuned stop's ops onto
   *  its neighbour. That is the class of failure the round-trip test exists
   *  for: an export that looks right and means something else. */
  authoredIndex: number;
  /** True for "aside" stops: no camera target, nothing to expand. */
  aside: boolean;
  ns: string | null;
  nodeId: string | null;
  mode: ExpandMode;
  /** Playhead range [t0, t1) within the tour, derived from the weights. */
  t0: number;
  t1: number;
  anchor: [number, number];
  zoomK: number;
  /** Resolved travel share: the stop's own, or the tour-wide default. */
  travelFrac: number | null;
  /** The nodes this stop's ops apply FROM. The subtree is grown from these
   *  along ownership edges at render time — resolved there rather than here
   *  because it depends on the edge set, which the ops themselves change. */
  scopeSeeds: string[];
}

export function compileTour(
  tour: Tour,
  graph: { nodes: Record<string, GraphNode> },
  interpolate: (text: string, context: string) => string = text => text
): { stops: CompiledStop[]; dropped: string[] } {
  const groupsPresent = new Set(Object.values(graph.nodes).map(node => node.group));
  const dropped: string[] = [];
  // The authored position is carried through the filter, because `index`
  // counts only the survivors and the export has to write back into the
  // authored array.
  const usable = tour.stops
    .map((s, authoredIndex) => ({ s, authoredIndex }))
    .filter(({ s }) => {
      if (s.at === "all" || s.at === "aside") return true;
      if (s.at.startsWith("ns:")) {
        if (groupsPresent.has(s.at.slice(3))) return true;
        dropped.push(s.at);
        return false;
      }
      if (graph.nodes[s.at.slice(5)]) return true;
      dropped.push(s.at);
      return false;
    });

  const total = usable.reduce((a, { s }) => a + (s.weight ?? 1), 0) || 1;
  let acc = 0;
  const stops = usable.map(({ s, authoredIndex }, index) => {
    const t0 = acc;
    acc += (s.weight ?? 1) / total;
    return {
      ...s,
      authoredIndex,
      bridge: s.bridge ? interpolate(s.bridge, `stop ${index} bridge`) : undefined,
      beat: s.beat ? interpolate(s.beat, `stop ${index} beat`) : undefined,
      index,
      ns: s.at.startsWith("ns:") ? s.at.slice(3) : null,
      nodeId: s.at.startsWith("node:") ? s.at.slice(5) : null,
      aside: s.at === "aside",
      mode: s.at === "aside" ? "collapsed" : (s.as ?? "fenced"),
      t0,
      t1: acc,
      anchor: s.camera?.anchor ?? tour.camera.anchor,
      zoomK: s.camera?.zoom ?? tour.camera.zoom,
      // null, not a baked-in default: the renderer owns the fallback, so a
      // change to PlanTiming.travelFrac still reaches every stop that has
      // not deliberately opted out of it.
      travelFrac: s.travelFrac ?? null,
      // A namespace stop seeds from its members; a node stop from that one
      // node; "all" and "aside" seed from nothing, because neither has a
      // subject whose subtree could be opened.
      scopeSeeds: s.at.startsWith("ns:")
        ? Object.values(graph.nodes)
            .filter(n => n.group === s.at.slice(3))
            .map(n => n.id)
        : s.at.startsWith("node:")
          ? [s.at.slice(5)]
          : [],
    } satisfies CompiledStop;
  });
  return { stops, dropped };
}

export function restingPlayhead(tourStops: readonly CompiledStop[]): number {
  const real = tourStops.filter(s => !s.aside);
  if (!real.length) return 0.5;
  const best = real.reduce((a, b) => (b.t1 - b.t0 > a.t1 - a.t0 ? b : a));
  return (best.t0 + best.t1) / 2;
}

export interface Playhead {
  stop: CompiledStop;
  local: number;
  /** 0..1 progress of the fly-in; 1 once the camera has arrived. */
  travel: number;
  phase: "travel" | "hold";
  prev: CompiledStop | null;
}

export function playheadAt(
  tourStops: readonly CompiledStop[],
  t: number,
  travelFrac: number
): Playhead | null {
  if (!tourStops.length) return null;
  const clamped = Math.min(0.99999, Math.max(0, t));
  const i = tourStops.findIndex(s => clamped >= s.t0 && clamped < s.t1);
  const stop = tourStops[i < 0 ? tourStops.length - 1 : i];
  const span = Math.max(1e-6, stop.t1 - stop.t0);
  const local = (clamped - stop.t0) / span;
  // Per-stop split wins; the argument is the tour-wide fallback.
  const frac = stop.travelFrac ?? travelFrac;
  const travel = Math.min(1, local / Math.max(0.01, frac));
  // The camera is visually parked well before travel reaches 1 — the last
  // fifth of an eased move covers almost no distance. Flipping the label at
  // 1 meant frames that had plainly arrived still read "IN TRANSIT".
  const ARRIVED = 0.8;
  return {
    stop,
    local,
    travel,
    phase: travel < ARRIVED ? "travel" : "hold",
    prev: stop.index > 0 ? tourStops[stop.index - 1] : null,
  };
}
