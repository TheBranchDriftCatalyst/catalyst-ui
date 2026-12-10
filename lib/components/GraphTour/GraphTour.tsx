import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useReducedMotion } from "./useReducedMotion";
import type { GraphEdge, GraphNode } from "./graphModel";
import type { PlanTiming } from "./timing";
import { playheadAt, type CompiledStop } from "./tourModel";
import { detectOwnership, endsOf, resolveDocking, type GraphOps, type NodeDock } from "./graphOps";
import { opsForStop, type StopOverrides } from "./stopOverrides";
import { dollyOfTourTime, tourTimeAtDolly } from "./tourTransport";
import { CLOCKS_AT_REST, ease, frameGain, travelClocks } from "./tourClocks";
import { pickLayout } from "./layouts";
import { buildField, type FieldGraph, type FieldOptions } from "./graphField";
import {
  boundsOf,
  fitField,
  projector,
  spanOf,
  type FieldBounds,
  type FieldSpan,
} from "./graphCamera";
import { GraphCanvas, type GraphCanvasFrame } from "./GraphCanvas";
import {
  HUE,
  cardLabel,
  cardReserveFor,
  edgeHitId,
  type Chip,
  type SceneEdge,
  type SceneGroup,
  type SceneNode,
} from "./graphScene";

/** A scroll-driven graph scene with consumer-supplied data and card content. */
const LOOSE = { t: 0, to: null } as const;

/** The box to frame when there is nothing to frame — a snapshot with no
 *  nodes at all. Reached only through `boundsOf` returning null twice, which
 *  cannot happen while the field has members. Stated rather than left
 *  implicit because the inline version of the fit reached this case with
 *  `midX = (Infinity + -Infinity) / 2` and handed `projector` a NaN. */
const EMPTY_FIELD: FieldBounds = {
  x0: 0,
  x1: 0,
  y0: 0,
  y1: 0,
  w: 1,
  h: 1,
  midX: 0,
  midY: 0,
};

export interface GraphTourFrame {
  stop: number;
  phase: "travel" | "hold";
  title: string | null;
  time: number;
}

export interface GraphTourProps {
  graph: FieldGraph;
  stops: readonly CompiledStop[];
  stageRef: RefObject<HTMLDivElement | null>;
  timing: PlanTiming;
  restPlayhead: number;
  id?: string;
  base?: GraphOps;
  layout?: string | null;
  fieldOptions?: FieldOptions;
  mutedBuckets?: readonly string[];
  playhead?: number | null;
  opsByStop?: StopOverrides;
  asideLabel?: ReactNode;
  onFrame?: (frame: GraphTourFrame) => void;
  renderStopDescription?: (stop: CompiledStop) => ReactNode;
  renderStopFooter?: (stop: CompiledStop) => ReactNode;
  renderNodeCard?: (id: string, ref: RefObject<HTMLDivElement | null>) => ReactNode;
}

const NO_OPS: GraphOps = {};

/** Clearance between the stop card and anything the camera frames, in CSS
 *  px. Wider than the 26px a fence hangs outside its node box, so the fence
 *  clears the card too and not just the cards and chips inside it. */
const CARD_GAP = 34;

/** Widest card the frame has to accommodate, in CSS px, measured with the
 *  real font at the largest scale a card is drawn at. Cached: the label set
 *  is fixed, so this is the same answer every frame.
 *
 *  The measuring moved next to the cards it reserves for (`cardReserveFor`).
 *  What belongs here is WHICH labels — the snapshot's, built EXACTLY as the
 *  draw spells them, suffix included. A summary node's "x7" is real width:
 *  measuring without it reserves too little and clips the widest card
 *  against the frame edge, which is the failure the one-constant arrangement
 *  was meant to prevent. */
function measureGraphCards(
  ctx: CanvasRenderingContext2D,
  nodes: Record<string, GraphNode>
): number {
  const labels = Object.values(nodes).map(node => {
    const base = cardLabel(node.name);
    const parts = Number(node.parts ?? 1);
    return parts > 1 ? `${base} ×${parts}` : base;
  });
  return cardReserveFor(ctx, labels);
}

/** Reads a numeric camera parameter off the playhead, interpolated from the
 *  PREVIOUS stop to the current one by `travel`.
 *
 *  Every per-stop camera value has to go through here. Mixing interpolated
 *  parameters with ones read straight off `head.stop` is what produced the
 *  hitch at stop boundaries: the eased ones arrive over the length of the
 *  travel, the raw ones arrive in a single frame. On the first stop there is
 *  nothing to come from, so the value is simply held. */
function lerpStop(
  head: { stop: CompiledStop; prev: CompiledStop | null } | null,
  travel: number,
  pick: (s: CompiledStop) => number,
  fallback: number
): number {
  if (!head) return fallback;
  const to = pick(head.stop);
  if (!head.prev) return to;
  const from = pick(head.prev);
  return from + (to - from) * travel;
}

export function GraphTour({
  graph,
  stops: tourStops,
  stageRef,
  timing,
  restPlayhead,
  id,
  base: tourOps = NO_OPS,
  layout,
  fieldOptions,
  mutedBuckets,
  playhead,
  opsByStop,
  asideLabel,
  onFrame,
  renderStopDescription,
  renderStopFooter,
  renderNodeCard,
}: GraphTourProps) {
  const tip = useRef<HTMLDivElement>(null);
  /** The driven depth, in a ref and DELIBERATELY not a dependency of the
   *  frame memo: a scrub changes it sixty times a second, and rebuilding the
   *  field — the layout, the docking caches, the chip row — on every one of
   *  those would make the control useless and reset the camera's own eased
   *  state besides. The loop reads it; nothing renders from it. */
  const driven = useRef<number | null>(null);
  useEffect(() => {
    driven.current = playhead ?? null;
  }, [playhead]);
  /** Per-stop ops overrides, in a ref for the same reason as the playhead and
   *  one more: adding them to the frame memo's dependencies would rebuild the
   *  LAYOUT on every checkbox, and the layout does not depend on the ops at
   *  all. It would also reset the camera's own eased `dolly`, so tightening
   *  a rule mid-scroll would jump the picture — which is the opposite of
   *  "re-resolves live, under the camera, in place". */
  const opsOverride = useRef<StopOverrides | undefined>(undefined);
  useEffect(() => {
    opsOverride.current = opsByStop;
  }, [opsByStop]);
  const stopIdxRef = useRef(-1);
  const phaseRef = useRef<"travel" | "hold">("hold");
  const [hoverId, setHoverId] = useState<string | null>(null);
  const stopCard = useRef<HTMLElement>(null);
  // Which tour stop is being read. -1 is the overview, before the tour starts.
  const [stopIdx, setStopIdx] = useState(-1);
  // Travel vs hold. Two states, so the copy can change without the card
  // remounting — the panel stays put while its line swaps.
  const [phase, setPhase] = useState<"travel" | "hold">("hold");
  const reduced = useReducedMotion();

  /** Pointer parallax. The camera's, not the canvas's — `GraphCanvas` owns
   *  hit testing and knows nothing about where this camera is pointed, so the
   *  one thing the tour still needs from the pointer is read here.
   *
   *  A ref, not state: it changes with every mouse move and nothing renders
   *  from it. */
  const parallax = useRef({ tx: 0, ty: 0 });
  useEffect(() => {
    // Only the PARALLAX is motion, and only the parallax is gated on reduced
    // motion. The hover cards are information; they live in `GraphCanvas` and
    // are never gated.
    if (reduced) {
      parallax.current = { tx: 0, ty: 0 };
      return;
    }
    const onMove = (e: PointerEvent) => {
      parallax.current = {
        tx: (e.clientX / innerWidth - 0.5) * 0.4,
        ty: (e.clientY / innerHeight - 0.5) * 0.22,
      };
    };
    addEventListener("pointermove", onMove, { passive: true });
    return () => removeEventListener("pointermove", onMove);
  }, [reduced]);

  // Built once per arrangement, not per frame: the field, the docking caches
  // and the per-stop closures below are the expensive part, and they do not
  // change with the scroll. The function this returns is what `GraphCanvas`
  // calls sixty times a second.
  //
  // `layoutName` is a dependency because the whole field is built here:
  // without it the controller's dropdown would change state and nothing on
  // screen. Changing it rebuilds, which is correct — a different arrangement
  // is a different field, not a tween.
  const frame = useMemo<GraphCanvasFrame>(() => {
    const strategy = pickLayout(layout);
    const sourceEdges = [...graph.edges];
    const dirs = detectOwnership(sourceEdges, graph.nodes);
    const baseDock = resolveDocking(tourOps, undefined, [], graph.nodes, sourceEdges, dirs);
    let reserve: number | undefined;
    const cardReserve = (ctx: CanvasRenderingContext2D) =>
      (reserve ??= measureGraphCards(ctx, graph.nodes));

    /* ── WHY COALESCE IS NOT APPLIED HERE ──────────────────────────────────
       `GraphOps.coalesce` is honoured by every surface that rebuilds its
       field when the ops change — `StaticGraph`, and the consequences pane
       through `inspectStop`. This one does not, and the reason is structural
       rather than an omission.

       ABSORB INTERPOLATES BECAUSE THE NODE SET IS CONSTANT. The field below
       is built once; `placed`, `index`, `membersOf`, `restingHidden` and the
       scene arrays are all parallel to it and written in place. A fold is
       then a per-node number in 0..1 that the draw eases across a move,
       which is what makes docking a MOVE rather than a cut.

       COALESCE CHANGES THE NODE SET. Three nodes become one, so there is no
       pairing between the previous stop's nodes and this one's to ease
       between — the honest rendering of a per-stop coalesce would be a cut,
       and a re-layout mid-scroll that also resets the camera's eased dolly.
       Upstream has the same transform and no such constraint: it re-renders
       on every state change and has no travelling camera to keep.

       So a coalesce authored on a stop would be a declared-and-ignored op
       here, which this file does not do quietly. The warning below fires at
       build time for exactly that, and `tourOps.coalesce` is unset. */
    const declared = tourStops.filter(s => s.ops?.coalesce);
    if (tourOps.coalesce || declared.length) {
      console.warn(
        `[planView] coalesce is declared ${tourOps.coalesce ? "on TOUR.ops" : ""}` +
          `${declared.length ? ` on stop(s) ${declared.map(s => s.at).join(", ")}` : ""}` +
          ` and the scroll-driven tour cannot apply it: merging nodes changes ` +
          `the node set, which this renderer builds once and interpolates ` +
          `across. Use it on /demo or in the configurator's pane, or make the ` +
          `field rebuild per stop first.`
      );
    }

    const { placed, groups, edges, edgeMeta, gedges, index, missing } = buildField(
      graph,
      strategy,
      fieldOptions
    );
    if (missing) {
      // A pile of nodes stacked on one group centre, rather than nodes that
      // quietly ceased to exist. Warned HERE and not in the field builder,
      // because whether a pile is worth a console line is a property of the
      // surface: the tour's field is the shipped one and a hole in it
      // matters; a three-node demo case has nowhere to hide one.
      console.warn(
        `[layout] strategy "${strategy.name}" placed no coordinate for ` +
          `${missing} node(s); they are stacked on their group centre.`
      );
    }

    // Docking is resolved PER STOP and memoised. Resolving it is a fixed
    // point over every edge in the graph — fine once per stop, not fine
    // sixty times a second.
    // Which nodes are invisible in the RESTING shape, parallel to `placed`.
    // Used by the fit so the camera frames what is on screen.
    const restingHidden = placed.map(p => baseDock.get(p.id)?.docked ?? false);

    const dockCache = new Map<number, Map<string, NodeDock>>();
    const dockFor = (stop: CompiledStop | null | undefined) => {
      if (!stop) return baseDock;
      let m = dockCache.get(stop.index);
      if (!m) {
        m = resolveDocking(
          tourOps,
          opsForStop(opsOverride.current, stop),
          stop.scopeSeeds,
          graph.nodes,
          sourceEdges,
          dirs
        );
        dockCache.set(stop.index, m);
      }
      return m;
    };

    /** Drop every cached resolution when the overrides change.
     *
     *  The three caches below exist because resolving docking is a fixed
     *  point over every edge in the graph — fine once per stop, not fine
     *  sixty times a second. They are keyed by stop, which was a complete
     *  key while a stop's ops could not change. Now they can, so the key
     *  needs the ops too; clearing on an identity change is the same thing
     *  and costs one comparison per frame instead of a composite key on
     *  every lookup. React state hands over a new object on every edit, so
     *  identity is exactly the signal. */
    let lastOverride: StopOverrides | undefined;
    let overrideSeen = false;
    const syncOverrides = () => {
      if (overrideSeen && opsOverride.current === lastOverride) return;
      overrideSeen = true;
      lastOverride = opsOverride.current;
      dockCache.clear();
      chipCache.clear();
      unionCache.clear();
    };

    /** Which satellites have folded into each owner's card.
     *
     *  This is the other half of docking, and without it folding would be
     *  pure subtraction: four hub nodes and thirty volumes would vanish and
     *  the picture would say less than before. A chip is the fact the edge
     *  was carrying, rendered at the size the fact deserves. */
    const chipCache = new Map<string, Map<string, Chip[]>>();
    const chipsFor = (stop: CompiledStop | null | undefined) => {
      const key = stop ? String(stop.index) : "base";
      let m = chipCache.get(key);
      if (m) return m;
      const dock = dockFor(stop);
      m = new Map<string, Chip[]>();
      for (const e of sourceEdges) {
        const ends = endsOf(e, dirs);
        if (!ends) continue;
        const d = dock.get(ends.sat);
        if (!d?.docked) continue;
        // null means duplicated across every owner, so it chips onto each.
        if (d.dockedTo !== null && d.dockedTo !== ends.owner) continue;
        const n = graph.nodes[ends.sat];
        if (!n) continue;
        const arr = m.get(ends.owner) ?? [];
        // One chip per satellite: an owner with two edges to the same
        // satellite should not wear its name twice.
        if (!arr.some(x => x.sat === ends.sat)) {
          arr.push({ sat: ends.sat, label: n.name, c: HUE(n.kind) });
        }
        m.set(ends.owner, arr);
      }
      chipCache.set(key, m);
      return m;
    };

    /** Chips for a stop BOUNDARY rather than for a stop.
     *
     *  Docking is interpolated between the previous stop and the current one,
     *  so at a boundary there are satellites moving in BOTH directions, and a
     *  chip set taken from the destination alone can only describe one of
     *  them. A satellite being released had its chip at the previous stop and
     *  none at this one, so it was simply absent from the boundary's first
     *  frame — the chip vanished in one frame while the node it came out of
     *  faded in over the whole travel. The union is what makes the hand-off
     *  symmetric; `dockT[si].t` already runs 1 -> 0 on release and 0 -> 1 on
     *  fold, so the per-chip alpha below needs no second case.
     *
     *  Destination order first, so a chip that survives the move keeps its
     *  slot in the row and a departing one trails and fades off the end. */
    const unionCache = new Map<string, Map<string, Chip[]>>();
    const chipsAcross = (
      prev: CompiledStop | null | undefined,
      stop: CompiledStop | null | undefined
    ) => {
      const key = `${prev?.index ?? "base"}>${stop?.index ?? "base"}`;
      let m = unionCache.get(key);
      if (m) return m;
      const to = chipsFor(stop),
        from = chipsFor(prev);
      if (to === from) {
        unionCache.set(key, to);
        return to;
      }
      m = new Map<string, Chip[]>();
      for (const [owner, arr] of to) m.set(owner, arr.slice());
      for (const [owner, arr] of from) {
        const cur = m.get(owner);
        if (!cur) {
          m.set(owner, arr.slice());
          continue;
        }
        for (const c of arr) if (!cur.some(x => x.sat === c.sat)) cur.push(c);
      }
      unionCache.set(key, m);
      return m;
    };

    // Stop -> group index, and the member list per group. Resolved once:
    // doing it per frame would be 60 linear scans a second for a constant.
    const giByName = new Map(groups.map((g, i) => [g.name, i]));
    // A stop's group: named directly, or the namespace of the node it names.
    // "all" resolves to -1, which the camera reads as "frame everything".
    const giOf = (st: CompiledStop | null | undefined) => {
      if (!st) return -1;
      if (st.ns) return giByName.get(st.ns) ?? -1;
      if (st.nodeId) return giByName.get(graph.nodes[st.nodeId]?.group ?? "") ?? -1;
      return -1;
    };
    const membersOf: number[][] = groups.map(() => []);
    placed.forEach((pl, i) => membersOf[pl.gi].push(i));

    // The scene arrays the draw reads, built ONCE. Only the projection and
    // the fold change with the scroll, and those are written in place rather
    // than reallocating every group and every edge sixty times a second.
    const sceneGroups: SceneGroup[] = groups.map(g => ({
      name: g.name,
      n: g.n,
      c: g.c,
      sx: 0,
      sy: 0,
      t: 0,
      // Runtime is the supporting cast, so its fence is drawn as scenery.
      // Which bucket that is comes from the repo's own layout, which this
      // file knows about and the drawing deliberately does not.
      subs: g.subs.map(s => ({
        key: s.key,
        n: s.n,
        muted: mutedBuckets?.includes(s.key) ?? false,
      })),
    }));
    const sceneEdges: SceneEdge[] = edges.map(([a, b], ei) => ({
      a,
      b,
      id: edgeHitId(edgeMeta[ei]),
      fold: 1,
    }));

    // The camera's own state, carried between frames: the eased pointer
    // parallax and the eased scroll depth.
    let px = 0,
      py = 0,
      dolly = 0;
    /** Frame timestamp of the previous tick, in seconds. Null before the
     *  first one. */
    let lastT: number | null = null;

    const readStage = () => {
      const stage = stageRef.current;
      if (!stage) return { dolly: 0, entry: 0, present: 0 };
      const r = stage.getBoundingClientRect();
      const span = r.height - innerHeight;
      return {
        dolly: span <= 0 ? 0 : Math.min(1, Math.max(0, -r.top / span)),
        // Fades up behind the hero as the stage approaches instead of being
        // simply on or off: a fixed layer that pops into existence reads as a
        // glitch, where a layer that resolves reads as depth.
        entry: Math.min(1, Math.max(0, 1 - r.top / Math.max(1, innerHeight))),
        // Keep the field visible before the stage arrives and fade as its bottom leaves.
        present: Math.min(1, Math.max(0, r.bottom / Math.max(1, innerHeight * 0.34))),
      };
    };

    // Where the stop card physically sits. MEASURED, not re-derived: its
    // position is a clamp() in tokens.css and a second expression for it
    // here would drift away the first time either is tuned.
    //
    // The LAYOUT box (offset*), not getBoundingClientRect(): the card enters
    // on a translateX and is centred by a translateY, and padding that
    // followed either transform would walk the camera for a third of a
    // second at every stop change. Where it SETTLES is the question.
    const cardBox = () => {
      const el = stopCard.current;
      const w = el?.offsetWidth ?? 0;
      if (!el || !w) return null;
      return { right: el.offsetLeft + w, top: el.offsetTop, w };
    };

    /** THE CARD FADES WITH THE WORLD.
     *
     *  It did not. The exit takes the canvas down to a tenth of its opacity
     *  and rises it out of frame while the final stop card sat at a measured
     *  1.000 beside it, then vanished in one frame when `layerA` crossed
     *  0.02 and React unmounted it. Measured at dolly 0.98: canvas 0.104,
     *  card 1.000.
     *
     *  Published as a custom property rather than as `style.opacity` so the
     *  entry animation and this can coexist: `sc-in` now animates only the
     *  slide, and `.stopcard { opacity: var(--sc-a, 1) }` is the one channel
     *  that decides visibility. The default of 1 is what the configurator's
     *  own surfaces and any still render get.
     *
     *  Written from the frame loop, which is where `layerA` is known, and
     *  guarded on change — the canvas's own opacity is set the same way one
     *  layer up. Three decimal places, matching `GraphCanvas`, so the two
     *  layers quantise identically and cannot drift a step apart. */
    let lastCardA = "",
      lastCardEl: HTMLElement | null = null;
    const setCardAlpha = (a: number) => {
      const el = stopCard.current;
      if (!el) {
        lastCardEl = null;
        return;
      }
      const v = a.toFixed(3);
      // The ELEMENT is part of the key, not just the value. Leaving the tour
      // and coming back mounts a fresh `.stopcard` with no `--sc-a` on it, so
      // a value-only guard would skip the write and leave the new card at the
      // stylesheet's default of 1 over a canvas that is still fading up.
      if (el === lastCardEl && v === lastCardA) return;
      lastCardEl = el;
      lastCardA = v;
      el.style.setProperty("--sc-a", v);
    };

    // `ease` is imported from `lib/tourClocks`, which is where the clocks it
    // shapes now live. It was defined here, and a second copy beside the
    // windowing arithmetic would be two expressions of one curve.
    // Group labels are drawn CENTRED on their dot and sit outside the node
    // bounding box on both sides — which is what was touching the left edge
    // while the field was still collapsed, long after the cards stopped
    // doing it. Half the widest name, measured once at the real font.
    let gHalf = 0;
    const groupHalfWidth = (ctx: CanvasRenderingContext2D) => {
      if (gHalf) return gHalf;
      const prev = ctx.font;
      ctx.font = '500 10px ui-monospace, "JetBrains Mono", monospace';
      for (const g of groups) gHalf = Math.max(gHalf, ctx.measureText(g.name).width / 2);
      ctx.font = prev;
      return gHalf;
    };
    const TILT = -0.62; // steeper look-down: this is a plan view, not a side view

    return ({ ctx, W, H, t }) => {
      // Before anything reads a cached docking. One identity compare on the
      // shipped site, where the ref is permanently undefined.
      syncOverrides();
      // Seconds since the last frame. The first frame has no predecessor, so
      // it eases by exactly one 60fps step rather than by zero (which would
      // waste a frame) or by `t` (which on a slow first paint is a jump).
      const dt = lastT === null ? 1 / 60 : t - lastT;
      lastT = t;
      const pGain = frameGain(0.05, dt);
      px += (parallax.current.tx - px) * pGain;
      py += (parallax.current.ty - py) * pGain;
      // Reduced motion shows the EXPANDED graph immediately — it skips the
      // journey rather than being stranded collapsed and unreadable.
      const stageNow = readStage();
      // Reduced motion lands on the READ state — bloomed, cards up, before the
      // exit. It used to pin dolly to 1, which was safe only while the exit
      // lived in CSS; now that liftoff is computed from dolly, 1 means "fully
      // flown away" and the graph vanished for exactly the people who cannot
      // scroll it back. Skipping the journey must not mean skipping the view.
      // Rest on a stop that EXISTS ON THE MAP. A fixed 0.6 happened to land
      // on stop 6, the aside — the one stop that deliberately has no node,
      // whose card says so on its face. Reduced-motion readers got the one
      // frame where the graph is not the subject, permanently. Derived from
      // the itinerary so it cannot drift when weights change.
      // restPlayhead is in TOUR space; the camera reads dolly, so map it back
      // through the same transform the playhead is derived by.
      const restDolly = dollyOfTourTime(timing, restPlayhead);
      const restPoint = Math.max(0, Math.min(timing.exitStart - 0.04, restDolly));
      // DRIVEN, not scrolled. The depth LANDS on the driven value instead of
      // easing 0.1/frame toward it: easing turns a scrub into a chase, and a
      // held frame that is still sliding is not a held frame. Nothing about
      // this branch exists on the shipped site — `driven.current` is null
      // unless an overlay is passing a playhead.
      const drive = driven.current;
      if (drive !== null) dolly = Math.min(1, Math.max(0, drive));
      else
        dolly +=
          ((reduced ? restPoint : stageNow.dolly) - dolly) * (reduced ? 1 : frameGain(0.1, dt));

      // LIFTOFF moved out of CSS. It used to be an animation on the pane, but
      // the pane is gone — a fixed layer has nothing to travel relative to, so
      // the rise, the scale and the fade are computed here and applied to the
      // camera. Same tunables, same feel, one place.
      const exitT = reduced
        ? 0
        : ease((dolly - timing.exitStart) / Math.max(0.01, 1 - timing.exitStart));
      // Reduced motion used to pin layerA to 1 unconditionally, so the
      // canvas AND the fixed stop card sat over every route — /projects and
      // the detail pages included — for exactly the readers who cannot
      // scroll them away. It should skip the JOURNEY, not the routing: the
      // graph still shows in full on the page that owns it, and not at all
      // on pages that do not. Gating on `entry` instead was too strong and
      // drew nothing until scrolled, which the smoke suite caught.
      // `entry` is "how close is the stage to the viewport", which is a fact
      // about the SCROLL and has no meaning when the depth is driven — the
      // reader may be parked at the top of the page while the overlay holds
      // stop 7. The exit still applies, because a frame inside the exit is
      // one worth being able to hold still and look at.
      const layerA =
        drive !== null ? 1 - exitT : reduced ? stageNow.present : stageNow.entry * (1 - exitT);
      // Past the exit the layer is invisible but the loop early-outs before
      // tour state is recomputed, so the final stop card stayed pinned over
      // every section below the tour. Clear it with the layer. A null scene
      // is "nothing to draw this frame"; `GraphCanvas` still publishes the
      // alpha, which is what fades the layer out.
      //
      // The clearing is the two lines below, and they were missing: this
      // comment described the fix while the code returned without doing it.
      // The stop-publication block further down is unreachable from here, so
      // once the card had been shown it stayed mounted at whatever stop it
      // was on — "03/10 HOLDING" pinned over the resume timeline for the
      // whole page under reduced motion, long after the canvas had gone.
      if (layerA <= 0.002) {
        if (stopIdxRef.current !== -1) {
          stopIdxRef.current = -1;
          setStopIdx(-1);
        }
        // AND THE SHARED STATE, which the clearing above did not touch.
        // `setStopIdx(-1)` unmounts this file's own card and nothing else, so
        // `tourState` kept asserting whatever stop the reader had last been
        // on. Two subtrees read that one fact and only one of them was being
        // cleared.
        //
        // REACHED WHEN `layerA` JUMPS, not when it ramps — worth stating,
        // because the publication block below already clears correctly at
        // `layerA <= 0.02`, so an eased scroll passes through a frame that
        // handles it before ever arriving here. Leaving the route is the
        // jump: `.zoomstage` goes with it, `readStage()` answers all zeroes,
        // and the layer drops from 1 to 0 between two frames with nothing in
        // between. The configurator outlives that navigation — `App` reads
        // `?graph_controller=true` once at mount — so off-route its stop
        // overview kept a row outlined and "drive the playhead" seeded from
        // a stop the page was nowhere near. Both measured at stop 05 by
        // `.superpowers/sdd/PLAN/step-17-shots/tourstate-probe.mjs`, which
        // navigates rather than scrolls for exactly this reason.
        onFrame?.({ stop: -1, phase: "hold", title: null, time: 0 });
        return { alpha: layerA, scene: null };
      }
      // The card is a sibling layer of the canvas and now carries the same
      // alpha. Set before the early-out's counterpart below so that the one
      // frame between "layer still visible" and "card unmounted" is not a
      // frame where the card is at full opacity over an empty canvas.
      setCardAlpha(layerA);

      // ── THE TOUR ────────────────────────────────────────────────────────
      // One namespace at a time, in the order `src/data/planTour.ts` lists
      // them. This replaces the staggered bloom where all 22 groups expanded
      // together: 74 nodes arriving at once is a texture, not information.
      // Expanding exactly one keeps the count on screen readable and gives
      // the camera somewhere to be.
      const tp = tourTimeAtDolly(timing, dolly);
      // The playhead is resolved by the DSL, not here: stop boundaries come
      // from per-stop WEIGHTS, so a dense namespace can hold longer than a
      // simple one without the renderer knowing anything about the itinerary.
      const head = tp > 0 ? playheadAt(tourStops, tp, timing.travelFrac) : null;
      const touring = !!head;

      // The previous stop that actually framed something, walking back over
      // collapsed ones. Taking only the immediate predecessor made this -1
      // after every `at:"all"` and every aside, which skipped the prev->next
      // interpolation entirely: position, extent and zoom all arrived in a
      // single frame. Measured at 1163px and x2.6 zoom across one frame at
      // the 00->01 boundary, against a 46px neighbour median. The same -1
      // also dropped the namespace an aside was holding open from gt 1 to 0
      // in one frame, popping it shut.
      //
      // Bounded walk: an itinerary of nothing but asides should not spin.
      //
      // Resolved HERE, above the clocks, because `cardT` needs to know
      // whether there is an outgoing namespace to carry a card out of frame.
      const prevG = (() => {
        let p = head?.prev ?? null;
        for (let guard = 0; p && p.mode === "collapsed" && guard < 8; guard++) {
          p = p.index > 0 ? tourStops[p.index - 1] : null;
        }
        return p ? giOf(p) : -1;
      })();

      // Raw, UN-eased progress through this move. `travelClocks` windows it
      // into the de-phased content clocks; the pull-back arc further down
      // reads it directly, because the arc is a function of the MOVE and not
      // of any one thing the move drives. Defaults to 1 — "arrived" — so the
      // arc's `rawT < 1` guard is false outside the tour.
      const rawT = head?.travel ?? 1;
      // FOUR CLOCKS, NOT ONE. `travel` is the camera's; `unfold` opens the
      // destination, `refold` closes the origin, and `cardT` is the union of
      // the two namespaces that have cards this frame. See lib/tourClocks.ts
      // for what sharing one clock between them cost.
      const { travel, unfold, refold, cardT } = touring
        ? travelClocks(rawT, prevG >= 0)
        : CLOCKS_AT_REST;

      // How folded each node is RIGHT NOW, interpolated between the previous
      // stop's shape and this one by `unfold` — the DESTINATION's clock, in
      // both directions, for the reasons stated on `dockOf` below. Docking
      // is no longer smeared across the whole flight: satellites drift into
      // and out of cards as the camera arrives, and at arc apogee everything
      // is a dot like everything else.
      const dPrev = dockFor(head?.prev),
        dCur = dockFor(head?.stop);
      const chipsByOwner = chipsAcross(head?.prev, head?.stop);
      const dockOf = (id: string): { t: number; to: string | null } => {
        const a = dPrev.get(id),
          b = dCur.get(id);
        const was = a?.docked ? a : null,
          now = b?.docked ? b : null;
        if (!was && !now) return LOOSE;
        // Docked at both ends of the move: stay folded, and prefer the
        // destination's owner if the two disagree.
        if (was && now) return { t: 1, to: now.dockedTo ?? was.dockedTo };
        // BOTH DIRECTIONS RIDE `unfold`, and that is not an oversight about
        // `refold`. A dock change is caused by the DESTINATION's ops
        // differing from the origin's — never by the origin closing — so the
        // destination's clock is the honest one for both, and putting them
        // in one window is what keeps the chip hand-off a hand-off: the chip
        // fades out of the card exactly as the node fades in beside it.
        //
        // On `refold` a release would finish by raw 0.45, while the group it
        // belongs to is still shut and `m` is still 0, so nothing would be
        // on screen to see it happen — and on the gitops stop, whose whole
        // subject is `release: ["Repo"], scope: "all"`, the fan would bloom
        // at arc apogee: the expensive event back at the widest shot, which
        // is the defect this split exists to remove.
        if (now) return { t: unfold, to: now.dockedTo }; // folding in
        return { t: 1 - unfold, to: was!.dockedTo }; // releasing
      };
      const idx = head ? head.stop.index : -1;
      // The camera aims at every stop; only non-collapsed stops EXPAND.
      const aimG = giOf(head?.stop);
      const active = head && head.stop.mode !== "collapsed" ? aimG : -1;

      // Only the active group is expanded; the one behind it is folding back
      // up. Everything else stays a labelled dot, which is what makes the
      // expansion read as a focus rather than a general unfolding.
      //
      // The two are on SEPARATE clocks. On one shared clock they crossed at
      // half-open each, so the mid-flight frame held two half-drawn
      // namespaces at once; `refold` closes the one behind before `unfold`
      // opens the one ahead, and between them the field is dots.
      const gt = groups.map((_, i) =>
        !touring
          ? 0
          : // During an aside the previous namespace stays expanded: the camera
            // has not moved, so collapsing what it is pointed at would empty
            // the frame for no reason.
            head?.stop.aside
            ? i === prevG
              ? 1
              : 0
            : i === active
              ? unfold
              : i === prevG
                ? 1 - refold
                : 0
      );

      // ── publish tour state, gated on the layer actually being visible ───
      // This used to run inside the tour block above, before layerA existed.
      // Past the exit the graph is invisible but `touring` is still true, so
      // the block re-asserted the final stop every frame and a later clear
      // just produced a flip-flop — the card stayed pinned over every section
      // below the tour. Visibility is the authority, so the publication has
      // to happen after it is computed, not before.
      const ph = head?.phase ?? "hold";
      const shown = touring && layerA > 0.02;
      const wantIdx = shown ? idx : -1;
      if (stopIdxRef.current !== wantIdx) {
        stopIdxRef.current = wantIdx;
        setStopIdx(wantIdx);
      }
      if (phaseRef.current !== ph) {
        phaseRef.current = ph;
        setPhase(ph);
      }
      onFrame?.({
        stop: wantIdx,
        phase: ph,
        title: shown ? (head!.stop.title ?? head!.stop.ns ?? "overview") : null,
        time: shown ? tp : 0,
      });

      // Camera push-in tracks the BLOOM and then holds. Past bloomEnd the pane
      // itself travels up and out, so continuing to move the camera fights it.
      const camT = Math.min(1, dolly / Math.max(0.01, timing.bloomEnd));
      // `cardT` comes from the clocks above. It used to be computed here as
      // `max(travel, 1 - travel)`, whose minimum over the whole move is 0.5
      // — so there was no frame of any flight on which the cards were not at
      // least half up, including the widest one.
      // Yaw tracks DOLLY, not elapsed time. It was `t * 0.045`, seconds
      // since the first frame, so with the scroll completely stationary the
      // field still slid — up to 26 px/s, 100-400px over a fifteen-second
      // read, while the card said HOLDING. A hold that does not hold is
      // worse than no hold: it reads as drift the reader cannot stop.
      // Tied to scroll, a still scrollbar is a still image, and the rotation
      // still accumulates across the page the way it used to.
      const yaw = (reduced ? 0.25 : dolly * 0.5) + px + camT * 0.3;
      // A flat strategy arranges meaning in x and y; tilting it shears its
      // rows into diagonals and destroys the structure it exists to show.
      // Not zero — a sliver of pitch keeps the field from reading as a flat
      // image pasted over the background.
      const pitchK = strategy.projection === "flat" ? 0.12 : 1;
      const pitch = (TILT + py + camT * 0.16) * pitchK;
      // FIT FROM THE PROJECTION, not from a world-space radius. Tuning
      // constants against one viewport is how the first version ended up
      // filling 25% of a 2.5:1 frame: the camera rotates x into depth and the
      // pitch compresses y, so world extent does not predict screen extent.
      // Project once at unit scale, measure, then scale to fill. The field is
      // small enough that the second pass is free — and it stays correct at
      // any aspect ratio. `zoom`, `ox` and `oy` are the answers the fit is
      // about to produce, so this first projector is built without them and
      // only `unit` is read from it.
      const view = projector({ yaw, pitch, zoom: 1, ox: 0, oy: 0, W, H });
      // ONE definition of where a node sits, used by BOTH the fit and the
      // draw. They had drifted apart: the fit expanded the group offset by
      // `m` and scaled only the group centre, while the draw
      // additionally multiplied the offset by (1 + cardT*0.75) and scaled the
      // whole sum. The fit was therefore measuring a field up to 1.75x
      // smaller than the one being painted, which is why nodes kept ending up
      // outside the frame no matter how the padding was tuned. Two
      // expressions for one fact is the bug; this is the fix.
      // Expansion is per-node via its own group's `m`, so an open namespace
      // spreads while its neighbours stay packed. Previously this was a
      // global factor, which is why everything had to move together.
      const world = (
        p: { x: number; y: number; z: number },
        g: { cx: number; cy: number; cz: number },
        m: number
      ) => {
        const e = m * (1 + m * 1.6);
        return [g.cx + (p.x - g.cx) * e, g.cy + (p.y - g.cy) * m, g.cz + (p.z - g.cz) * e] as const;
      };

      // Undocked world position for EVERY node, computed in full before
      // anything reads it: a satellite that is folding flies to its owner's
      // world position, and the owner can come later in the array.
      const Wp = placed.map(p => world(p, groups[p.gi], gt[p.gi]));
      const dockT = placed.map(p => dockOf(p.id));

      /** Where node `i` actually is this frame, docking applied. ONE
       *  definition, shared by the camera's aim point and the draw —
       *  `world` above is this file's standing receipt for what two
       *  expressions of one position cost. */
      const dockedWorld = (i: number) => {
        const d = dockT[i],
          w = Wp[i];
        if (d.t <= 0 || !d.to) return w;
        const ti = index.get(d.to);
        if (ti === undefined) return w;
        const o = Wp[ti];
        return [
          w[0] + (o[0] - w[0]) * d.t,
          w[1] + (o[1] - w[1]) * d.t,
          w[2] + (o[2] - w[2]) * d.t,
        ] as const;
      };
      /** Projection into the FIT's own space — before zoom and offset, which
       *  are what the fit is about to decide. */
      const unitOf = (w: readonly [number, number, number]) => view.unit(w[0], w[1], w[2]);

      // Unit-space positions are kept, not just the bounds: the camera needs
      // to aim at one namespace, and that target has to be measured in the
      // same space the fit is computed in or the two disagree.
      const unit = new Array<{ x: number; y: number }>(placed.length);
      // Where the camera is ALLOWED to aim. Same positions with this frame's
      // docking applied, and null for a node folded all the way into a chip,
      // which draws nothing at all. `unit` cannot answer this: it is built
      // from `world()` before docking, so a namespace whose members mostly
      // fold was framed around a centroid with nothing at it and its one
      // surviving node ended up off to the side of the frame.
      const aim = new Array<{ x: number; y: number } | null>(placed.length);
      for (let i = 0; i < placed.length; i++) {
        // Positions are kept for EVERY node — the camera may aim at one that
        // is folded — but only nodes that are actually drawn widen the box
        // (see `boundsOf`'s `include`). Resting rather than per-frame docking,
        // so the fit does not breathe as stops change.
        unit[i] = unitOf(Wp[i]);
        aim[i] = dockT[i].t >= 0.999 ? null : unitOf(dockedWorld(i));
      }
      // Degenerate only if every node is folded, which would be a tour that
      // hides its own subject; fall back to the full set. The third fallback
      // is a field with no nodes at all — nothing to frame, so a zero box
      // keeps the camera finite instead of handing `projector` the NaN
      // midpoint that `(Infinity + -Infinity) / 2` used to produce here.
      const field: FieldBounds =
        boundsOf(unit, i => !restingHidden[i]) ?? boundsOf(unit) ?? EMPTY_FIELD;
      const bw = field.w,
        bh = field.h;
      const midX = field.midX,
        midY = field.midY;

      const gh = groupHalfWidth(ctx);
      let padL = Math.max(34, gh + 14);
      // The node-card reserve is SPECULATIVE — the widest card that COULD be
      // drawn, measured once at the font the canvas draws it in — where padB
      // below reserves an opaque panel that is really on the frame. At 1600
      // CSS px it asks for a sixth of the width and gets it; at 390 it asks
      // for 290 of 390 and the camera was left a strip narrower than the card
      // it was making room for. Capped at a third of the frame for the same
      // reason the narrow stop card is cleared on the BOTTOM instead of the
      // left a few lines down: a clearance that would leave no frame at all
      // is taken as far as the frame can give it, and no further. The widest
      // card can then clip against the edge on a phone, which is a worse
      // picture than it is on a desktop and a far better one than a field
      // squeezed into the left tenth of the viewport.
      const padR = Math.min(Math.max(cardReserve(ctx), gh) + 26, W / 3);
      // padT clears the sticky section heading: the namespace fence hangs
      // its name tab 17px ABOVE the box, and at 44 that tab slid under the bar.
      const padT = 74;
      let padB = Math.max(58, 32 + 24);
      // The stop card is an opaque fixed panel sitting ON the frame, so the
      // camera has to treat it as an edge rather than as empty space. With
      // only the group-label reserve here the open namespace was framed
      // THROUGH it: at three of the eleven stops a node card or a chip row
      // was drawn where nothing could read it, while the right of the frame
      // stayed empty. The clearance is CARD_GAP past its right edge, which
      // also covers the 26px the fence hangs outside the node box.
      const card = cardBox();
      if (card) {
        // The narrow layout parks the card along the BOTTOM edge instead.
        // Reserving its width on the left there would leave no frame at all,
        // so the clearance is taken on the axis the card actually occupies.
        if (card.w > W * 0.6) padB = Math.max(padB, H - card.top + CARD_GAP);
        else padL = Math.max(padL, card.right + CARD_GAP);
      }
      const pads = { left: padL, right: padR, top: padT, bottom: padB };

      // Where ONE GROUP is and how big it is — the frame the camera commits
      // to. Measured over the nodes that SURVIVE THE FOLD, at the positions
      // they are drawn at: `aim` is null for a node folded all the way into
      // a chip, and `spanOf` skips those. A namespace whose members mostly
      // fold used to be framed around the centroid of all of them, so the
      // camera aimed at empty space, the one node still on the map sat off to
      // one side, and the zoom was computed from an extent spanning nodes
      // that are not there — which is how a single-node stop ended up filling
      // 2.5% of its frame.
      const spanOfGroup = (gi: number): FieldSpan => {
        const s = spanOf(membersOf[gi], i => aim[i]);
        if (s) return s;
        // Every member folded. The stop still has to be framed somewhere and
        // the group's own centre is the only honest answer left.
        const g = groups[gi];
        const u = unitOf([g.cx, g.cy, g.cz] as const);
        return { x: u.x, y: u.y, w: 1, h: 1 };
      };

      let focusAmt = 0,
        fx = midX,
        fy = midY,
        fw = bw,
        fh = bh;
      if (aimG >= 0) {
        const A = spanOfGroup(aimG);
        if (prevG >= 0) {
          const B = spanOfGroup(prevG);
          fx = B.x + (A.x - B.x) * travel;
          fy = B.y + (A.y - B.y) * travel;
          fw = B.w + (A.w - B.w) * travel;
          fh = B.h + (A.h - B.h) * travel;
        } else {
          // Nothing focused before this: fly in from the WIDE field rather
          // than arriving already there. This is the opening push, and it
          // was a cut.
          fx = midX + (A.x - midX) * travel;
          fy = midY + (A.y - midY) * travel;
          fw = bw + (A.w - bw) * travel;
          fh = bh + (A.h - bh) * travel;
        }
        // The 0.05 ramp is saturated for any dolly past tourStart + 0.05,
        // i.e. before the first stop even begins, so it could never ease the
        // first push — `travel` is what carries it.
        focusAmt =
          prevG >= 0
            ? ease((dolly - timing.tourStart) / 0.05)
            : Math.min(ease((dolly - timing.tourStart) / 0.05), travel);
      } else if (head?.stop.aside && prevG >= 0) {
        // An aside is not a move. The camera holds exactly where the last
        // stop left it while the card speaks for something off-map; pulling
        // back here would imply the subject is somewhere in the field.
        const B = spanOfGroup(prevG);
        fx = B.x;
        fy = B.y;
        fw = B.w;
        fh = B.h;
        focusAmt = ease((dolly - timing.tourStart) / 0.05);
      } else if (head && prevG >= 0) {
        // Leaving a focused namespace for a wide shot. Without this the
        // aim target vanishes the instant the stop changes and focusAmt
        // drops to 0 in a single frame — a cut, in the middle of a move
        // that is supposed to read as pulling back.
        const B = spanOfGroup(prevG);
        fx = B.x;
        fy = B.y;
        fw = B.w;
        fh = B.h;
        focusAmt = ease((dolly - timing.tourStart) / 0.05) * (1 - travel);
      }

      // Pull-back arc. A straight dolly between two namespaces spends its
      // whole length looking at empty space between them; bowing out toward
      // the full field mid-flight means the travel shows the constellation
      // you are moving through. Zero at both ends, so arrival and departure
      // framing are untouched. Skipped on the first fly-in, which should be
      // a simple push from the overview.
      // `rawT` is resolved up with the clocks — the arc and the de-phasing
      // windows are two readers of one playhead.
      // Not on an aside. The arc exists to show the constellation you are
      // travelling THROUGH, and an aside has no destination — letting it bow
      // out pulled the camera wide while the card said the camera was parked,
      // which is the comment and the behaviour disagreeing in public.
      // 0.7 STAYS, and the proposal to cut it to 0.45 was tried and dropped.
      // The motion review offered it as reasoned-not-tried, on the grounds
      // that the apogee frame was unreadable — which it was, and which the
      // de-phased clocks fixed instead. At apogee both group spans are now
      // points (`gt` is 0 either side of the hand-over), so the arc alone
      // decides the width of that frame: `fw` is `bw * arc`.
      //
      // Measured at 0.45 on the unfiltered graph: the apogee frames lose mid
      // alpha (50.1k -> 48.1k px) but gain two thirds more faint coverage
      // (68.0k -> 112.0k) and drop 9 points of mean alpha, because a tighter
      // frame is a higher zoom — the same dots, drawn larger and further
      // apart, with their glow tails over more of the canvas. That is LESS
      // of the constellation, and showing the constellation you are crossing
      // is the entire reason the arc exists. Narrowing it now would undo the
      // thing the split just made worth looking at.
      if (prevG >= 0 && rawT > 0 && rawT < 1 && !head?.stop.aside) {
        const arc = Math.sin(Math.PI * rawT) * 0.7;
        fw += (bw - fw) * arc;
        fh += (bh - fh) * arc;
        fx += (midX - fx) * arc * 0.6;
        fy += (midY - fy) * arc * 0.6;
      }

      // Interpolated prev→stop, NOT read off the current stop. Position and
      // extent above already glide across a stop boundary; when zoomK and
      // anchor were taken from `head.stop` alone they CUT at it instead, so
      // three of the camera's five parameters eased while two jumped. That
      // is the hitch at every stop change, and it is invisible in a still
      // frame — which is why it survived this long. One `travel` for all five.
      const zoomK = lerpStop(head, travel, s => s.zoomK, 1);
      // Off-centre while focused so the stop's card has a side to live on.
      // Interpolated for the same reason as zoomK: two consecutive stops that
      // park the card on opposite sides used to swap it across the frame in
      // one frame.
      const axF = lerpStop(head, travel, s => s.anchor[0], 0.5);
      const ayF = lerpStop(head, travel, s => s.anchor[1], 0.5);

      // THE FIT ITSELF IS NOT HERE. Everything above decides what the tour
      // wants — which group, how far committed, how wide the pads have to be
      // around a card this file measured — and `fitField` turns that into one
      // zoom and one pan. The configurator asks the same function with its
      // own answers, so there is exactly one expression of where the camera
      // stands however many surfaces draw the graph.
      //
      // The exit arrives as `zoomMul`/`panY` rather than being applied to the
      // result: `ox`/`oy` are derived FROM the zoom, so scaling afterwards
      // would leave the pan describing a zoom that is not the one on screen.
      const fit = fitField({
        field,
        frame: { x: fx, y: fy, w: fw, h: fh },
        focus: focusAmt,
        pads,
        W,
        H,
        anchor: [axF, ayF],
        zoomK,
        focusZoom: timing.focusZoom,
        zoomMul: 1 + exitT * (timing.exitScale - 1),
        panY: exitT * timing.exitRise * H,
      });

      // Glyph scale tracks the extent actually on screen — the focused group
      // once we are in the tour, the whole field before it.
      const gScale = Math.min(1.15, Math.max(0.6, 520 / Math.max(1, fit.seen * fit.zoom)));

      // The same angles the fit was measured through, now with the zoom and
      // pan it decided. `screen` is `unit` scaled and offset, so the frame
      // the camera measured is the frame it paints.
      const cam = projector({
        yaw,
        pitch,
        zoom: fit.zoom,
        ox: fit.ox,
        oy: fit.oy,
        W,
        H,
      });

      // The group proxies, in place. Mutated rather than reallocated: the
      // names, counts, colours and buckets are fixed for the life of the
      // field, and only the projection moves.
      groups.forEach((g, i) => {
        const q = cam.screen(g.cx, g.cy, g.cz);
        sceneGroups[i].sx = q.sx;
        sceneGroups[i].sy = q.sy;
        sceneGroups[i].t = gt[i];
      });
      // World positions first, THEN docking, then projection — a satellite
      // has to fly to where its owner actually ends up this frame, and the
      // owner's own position depends on its group's expansion. `Wp`,
      // `dockT` and `dockedWorld` are computed up with the fit, because the
      // camera's aim point needs the same answer this draw does.
      const P: SceneNode[] = placed.map((p, i) => {
        const w = dockedWorld(i);
        const q = cam.screen(w[0], w[1], w[2]);
        // Folding rides the EXISTING visibility channel rather than adding a
        // parallel one. `m` already gates alpha, hit-testing and which of the
        // three edge resolutions applies, so a folded node leaves all of them
        // together and nothing has to learn about docking separately.
        return {
          ...q,
          c: p.c,
          r: p.r,
          m: gt[p.gi] * (1 - dockT[i].t),
          label: p.label,
          id: p.id,
          gi: p.gi,
          sg: p.sg,
          dock: dockT[i],
        };
      });

      /** How much of an edge survives docking. 1 draws it, 0 folds it away. */
      const foldOf = (e: GraphEdge): number => {
        const ends = endsOf(e, dirs);
        if (!ends) return 1; // not an ownership edge
        const si = index.get(ends.sat);
        const d = si === undefined ? undefined : dockT[si];
        if (!d || d.t <= 0) return 1;
        // A satellite folding into THIS owner takes this edge with it. One
        // duplicated across all its owners (`to` null) takes every ownership
        // edge it has — that is the point of duplicating it.
        return d.to === null || d.to === ends.owner ? 1 - d.t : 1;
      };
      // Everything the draw needs, in the shapes it reads. The FOLD is the
      // only per-edge value that changes with the scroll, so it is written
      // into the prebuilt array in place; an edge's ends and its id do not
      // move.
      for (let ei = 0; ei < sceneEdges.length; ei++) {
        sceneEdges[ei].fold = foldOf(edgeMeta[ei]);
      }

      return {
        alpha: layerA,
        scene: {
          nodes: P,
          groups: sceneGroups,
          groupEdges: gedges,
          edges: sceneEdges,
          active,
          // Whether the open namespace wears a fence is a per-stop
          // declaration, not a property of the field.
          fenced: head?.stop.mode === "fenced",
          // The fence and the frame-port badges belong to the namespace that
          // is OPENING, so they ride its clock. They used to be handed
          // `travel`, which put a fence around a group that was still a dot.
          unfold,
          focus: focusAmt,
          cardT,
          gScale,
          // The dot pulse is the only thing in the draw that moves on its
          // own, so it is the only thing reduced motion has to hold still.
          time: reduced ? null : t,
          chips: chipsByOwner,
          cardReserve: cardReserve(ctx),
        },
      };
    };
  }, [
    reduced,
    stageRef,
    timing,
    layout,
    graph,
    tourStops,
    tourOps,
    fieldOptions,
    mutedBuckets,
    restPlayhead,
    onFrame,
  ]);

  const stop = stopIdx >= 0 ? tourStops[stopIdx] : undefined;
  const edge = hoverId?.startsWith("edge:") ? hoverId.slice(5).split("|") : null;

  return (
    <>
      <GraphCanvas id={id} frame={frame} tipRef={tip} onHover={setHoverId} />
      {/* Keep the card mounted between stops so its entry animation plays once. */}
      {stop && (
        <aside ref={stopCard} className="stopcard" data-aside={stop.aside || undefined}>
          <div className="sc-n">
            {String(stopIdx + 1).padStart(2, "0")}
            <i>/{String(tourStops.length).padStart(2, "0")}</i>
            <em className={`sc-ph ph-${phase}`}>{phase === "travel" ? "in transit" : "holding"}</em>
          </div>
          <h3>{stop.title ?? stop.ns ?? "overview"}</h3>
          {stop.aside && asideLabel && <p className="sc-aside">{asideLabel}</p>}

          {/* The journey is carried by WHICH line is showing. Arriving
              somewhere plays the bridge — why we came here from there —
              and settling plays the beat. Both are the site's voice. */}
          <p className={`sc-line ${phase === "travel" && stop.bridge ? "is-bridge" : "is-beat"}`}>
            {phase === "travel" && stop.bridge ? stop.bridge : (stop.beat ?? stop.bridge)}
          </p>

          {renderStopDescription?.(stop)}
          <div className="sc-foot">{renderStopFooter?.(stop)}</div>
        </aside>
      )}
      {edge && (
        /* Same shell as the node card so the two read as one mechanism.
           Deliberately thin: the graph knows the relation and its ends, and
           nothing else is true yet. A description layer keyed on the edge id
           can add prose here without touching the renderer. */
        <div className="nodecard" ref={tip} role="tooltip" aria-live="polite">
          <div className="nc-head">
            <span className="nc-kind k-edge">{edge[2]}</span>
            <b>{graph.nodes[edge[0]]?.name ?? edge[0]}</b>
          </div>
          <div className="nc-facts">
            <span>&rarr; {graph.nodes[edge[1]]?.name ?? edge[1]}</span>
          </div>
        </div>
      )}
      {hoverId && !edge && renderNodeCard?.(hoverId, tip)}
    </>
  );
}
