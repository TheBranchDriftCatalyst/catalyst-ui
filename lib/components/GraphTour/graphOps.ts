import { coalesceBuckets } from "../../graph/operations";
import type { EdgeKind, GraphEdge, GraphNode } from "./graphModel";

/* ═══════════════════════════════════════════════════════════════════════════
   GRAPH OPS — the tour changes the graph, not just the camera
   ═══════════════════════════════════════════════════════════════════════════

   A stop does not only say WHERE to look. It says WHAT SHAPE the graph is in
   while you look at it. The operation this file implements is DOCKING:

       released                     docked
       ─────────                    ──────
       ┌──────┐      owns-db        ┌─────────────┐
       │ app  │ ───────────────▶    │ app         │
       └──────┘      ┌────┐         │  [postgres] │   ← satellite is a chip,
                     │ db │         └─────────────┘     its edge is not drawn
                     └────┘

   A satellite — a database, a volume, the repo it deploys from, the ingress
   that fronts it — either stands alone as a node with an edge, or folds into
   its owner's card as a chip. Folding removes a node AND an edge from the
   picture, which is the whole reason a field of this size stays legible.

   ── why this is an OPERATION and not a zoom threshold ────────────────────
   A threshold can only snap: above zoom X the chip pops out into a node. The
   tour needs it to happen ACROSS a move — satellites drifting out of a card
   over the length of the flight in, edges fading up as they go. So docking
   is a per-node STATE the tour sets, and the renderer interpolates between
   the previous stop's state and this one using the same eased `travel` that
   drives the camera. Everything arrives together or nothing does.

   ── why it is scoped to a SUBTREE ────────────────────────────────────────
   Arriving at `boomtime` should open boomtime. Not the whole field — that
   would be a different picture at every stop, which is noise. So a stop's
   ops apply to its target's subtree and everything else keeps the baseline.

   ── naming, so this does not get confused later ──────────────────────────
   system-graph calls this ABSORB, and reserves COALESCE for a different
   transform: merging N nodes of one kind that share an axis value into a
   single ×N rollup. BOTH are implemented here now — absorb in this half of
   the file, coalesce in the section at the bottom. They are independent
   operations over the same graph and both can be active at once; the one
   place they meet is a single precedence rule, stated where it is enforced
   in `resolveDocking`.
   ═══════════════════════════════════════════════════════════════════════ */

type NodeKind = GraphNode["kind"];

/** The node KIND that sits on the satellite end of each ownership edge.
 *
 *  Semantics, which are stable, rather than arrow direction, which is not.
 *  `owns-volume` means a Volume is owned no matter which way the producer
 *  chose to write the arrow; `deployed-from` means a Repo is the shared
 *  source. A kind absent here is not an ownership edge and never docks. */
const SATELLITE_KIND = {
  "owns-db": ["Database"],
  "owns-volume": ["Volume"],
  "deployed-from": ["Repo"],
  ingress: ["Zone"],
  serves: ["Zone", "Cloud"],
} as Partial<Record<EdgeKind, string[]>>;

/** Direction of last resort, for a kind present in the data with none of its
 *  expected node kinds at either end. */
const OWNERSHIP_HINT = {
  "owns-db": "dst",
  "owns-volume": "dst",
  "deployed-from": "src",
  serves: "src",
  ingress: "src",
} as Partial<Record<EdgeKind, "src" | "dst">>;

/** Ownership direction, DERIVED from the graph rather than declared.
 *
 *  A hard-coded table broke the moment the data source changed. The old
 *  collector wrote `deployed-from` as repo→app; the graph service writes it
 *  app→repo. Read with the wrong direction, every app became a satellite of
 *  its repo, no repo ever folded, and fifty edges fanned across the frame —
 *  and it presented as the fold having silently stopped working.
 *
 *  The first attempt counted distinct endpoints, on the theory that a
 *  satellite is the shared end. That is true of `deployed-from` (fifty apps,
 *  nine repos) and false of `owns-volume` (six owners, twelve volumes),
 *  where one owner holds many — so cardinality cannot tell an owned thing
 *  from a shared one, and it mis-read volumes as owners.
 *
 *  What does distinguish them is what the node at each end IS. Both spellings
 *  of an arrow are defensible; a Volume is the owned end of `owns-volume`
 *  under either. So each edge kind declares the node kind it expects on its
 *  satellite end, and the direction is whichever end actually holds it. */
export function detectOwnership(
  edges: GraphEdge[],
  nodes: Record<string, GraphNode>
): Partial<Record<EdgeKind, "src" | "dst">> {
  const atSrc = new Map<string, number>(),
    atDst = new Map<string, number>();
  for (const e of edges) {
    const want = SATELLITE_KIND[e.kind];
    if (!want) continue;
    const bump = (m: Map<string, number>) => m.set(e.kind, (m.get(e.kind) ?? 0) + 1);
    if (want.includes(nodes[e.src]?.kind)) bump(atSrc);
    if (want.includes(nodes[e.dst]?.kind)) bump(atDst);
  }
  const out: Partial<Record<EdgeKind, "src" | "dst">> = {};
  for (const kind of Object.keys(SATELLITE_KIND) as EdgeKind[]) {
    const a = atSrc.get(kind) ?? 0,
      b = atDst.get(kind) ?? 0;
    // Neither end carries the expected kind: the snapshot is shaped in a way
    // this table does not describe. Fall back rather than guess, and say so,
    // because the symptom of a wrong direction is a fan nobody attributes to
    // a direction.
    if (!a && !b) {
      out[kind] = OWNERSHIP_HINT[kind];
      if (edges.some(e => e.kind === kind)) {
        console.warn(
          `[graphOps] ${kind} edges carry no ${SATELLITE_KIND[kind]!.join("/")} ` +
            `at either end; assuming the satellite is the ${out[kind]}.`
        );
      }
      continue;
    }
    out[kind] = a >= b ? "src" : "dst";
  }
  return out;
}

/** The satellite and owner ends of an ownership edge, or null when the edge
 *  is not an ownership edge at all. */
export function endsOf(
  e: GraphEdge,
  dirs: Partial<Record<EdgeKind, "src" | "dst">>
): { sat: string; owner: string } | null {
  const end = dirs[e.kind];
  if (!end) return null;
  return end === "dst" ? { sat: e.dst, owner: e.src } : { sat: e.src, owner: e.dst };
}

/** A node set closed under OWNERSHIP: the seeds, plus everything they own,
 *  plus everything those own, and so on.
 *
 *  Downward only — owner to satellite, never satellite back up to owner.
 *  That restriction is load-bearing, and the first version did not have it.
 *  Walking in both directions looks harmless and is not: one shared label
 *  node ruins it. `repo/flux` is owned by every app in the cluster, so
 *  db -> its app -> flux -> every other app made EVERY subtree the entire
 *  field, silently turning subtree-scoped ops back into global ones. Two
 *  tests caught it from opposite ends.
 *
 *  Downward is also the honest reading of "boomtime's subtree": the things
 *  boomtime owns. A database does not own the app that uses it.
 *
 *  Direction here means ownership, not edge direction — those disagree. The
 *  snapshot writes `owns-db` as owner->satellite but `deployed-from` as
 *  satellite->owner, so a subtree built on raw `src`/`dst` would walk down
 *  one kind and up another. `endsOf` normalises that first. */
export function subtreeOf(
  seeds: Iterable<string>,
  edges: GraphEdge[],
  dirs: Partial<Record<EdgeKind, "src" | "dst">>
): Set<string> {
  const out = new Set<string>(seeds);
  // Fixed point rather than one pass: a satellite may own satellites of its
  // own, and an app's database has its own volume.
  for (;;) {
    let grew = false;
    for (const e of edges) {
      const ends = endsOf(e, dirs);
      if (!ends) continue;
      if (out.has(ends.owner) && !out.has(ends.sat)) {
        out.add(ends.sat);
        grew = true;
      }
    }
    if (!grew) return out;
  }
}

/** What a stop does to the graph. Absent fields inherit the tour's baseline;
 *  a stop declares only what differs from it.
 *
 *  Merged, never accumulated. If a stop's ops layered onto the PREVIOUS
 *  stop's rather than onto the baseline, reordering two stops would silently
 *  change every stop after them — and this tour's first rule is that array
 *  order is scroll order, with no hidden state carried between entries. */
export interface GraphOps {
  /** Kinds that fold into their owner's card as chips. */
  absorb?: NodeKind[];
  /** Kinds forced to stand alone, overriding `absorb`. Applied last. */
  release?: NodeKind[];
  /** Owner count at which a satellite stops being a dependency and becomes a
   *  LABEL. At or above it the satellite folds into every owner at once as a
   *  chip; below it, a multi-owner satellite is released so that no owner's
   *  dependency is erased.
   *
   *  Degree, not kind, because kind turned out to be the wrong axis. The four
   *  noisiest nodes in this graph are a Flux repo (35 owners), an Argo repo
   *  (29), an ingress gateway (32) and a LAN DNS zone (28) — three different
   *  kinds, one shared property. Each draws a fan across the entire field
   *  that says only "deployed by flux" or "reachable on the LAN", which a
   *  chip says better and smaller. system-graph reached the same conclusion
   *  from the other direction and hides its hub node by default as "a
   *  universal-degree node that adds noise, not signal" (`app.js:170`).
   *
   *  It also gets the DNS zones right with no special case: the LAN zone has
   *  28 owners and folds, the public zone has 3 and stays a visible node with
   *  its edges — which is the distinction system-graph hand-codes.
   *
   *  Default 8. Below that a satellite is still plausibly a shared
   *  dependency worth drawing. */
  hubAt?: number;
  /** Kinds that fold into many owners regardless of degree — an override for
   *  when a satellite is a label even though few things own it. */
  duplicate?: NodeKind[];
  /** Kinds rolled up into `×N` nodes, each by one axis field. A kind absent
   *  is EXPANDED, which is the default for every kind — so a configuration
   *  that declares no coalesce draws the graph that was drawn before this
   *  operation existed.
   *
   *  FIELD-WIDE, and not restricted by `scope`, which is the one place this
   *  deliberately differs from `absorb`. Absorb is a per-node verdict, so
   *  applying it to a subtree leaves the rest of the field at the baseline
   *  and the picture stays coherent. Coalesce changes node IDENTITY: rolling
   *  up half of a kind's nodes and leaving the other half as peers draws the
   *  same kind two different ways in one frame, and the ×N count no longer
   *  accounts for the kind. Upstream has no scope for it either.
   *
   *  Keyed by kind name rather than typed `Partial<Record<NodeKind, string>>`
   *  for the reason `GraphNode.kind` is `string`: the ingest decides what
   *  kinds exist and that is being made configurable. */
  coalesce?: Record<string, string | undefined>;
  /* ── the rest of the view surface ──────────────────────────────────────
   * These four complete the set of graph OPERATIONS system-graph's control
   * panel and context menu offer (`demo/index.html` #controls, and the
   * `ctxHead`/`foldRow`/`edgeRow` menu in `demo/app.js`). They live here
   * rather than in a component's state for the reason the rest of this
   * interface does: an operation that cannot be authored on a stop and
   * cannot be exported is a session toy, and the export's round-trip
   * identity is what makes tuning safe.
   *
   * The first three are FIELD-WIDE for the same reason `coalesce` is — each
   * changes the node or edge SET, and applying that to a subtree draws the
   * same kind two ways in one frame. `absorbXor` is per-node and so is
   * resolved per node, like `absorb`. */
  /** Node ids removed from the picture entirely, with every edge that
   *  touches them. Upstream's `hidden` set, and its "hidden: N · show all"
   *  readout is the count of this. */
  hide?: string[];
  /** Edge kinds not drawn. Upstream's per-kind `edge types` toggles.
   *
   *  The node set is UNCHANGED: hiding `deployed-from` removes the lines, not
   *  the repos. That is upstream's behaviour and it is the useful one — the
   *  question an edge toggle answers is "what does the field look like
   *  without this relationship", and deleting the nodes answers a different
   *  one. A repo left with no visible edge is then a node standing alone,
   *  which is the truthful picture. */
  hideEdgeKinds?: EdgeKind[];
  /** The field to CLUSTER by, replacing each node's `group`.
   *
   *  Upstream's `group by` segmented control, which offers exactly two
   *  values. This generalises it to any discovered axis rather than
   *  hard-coding a pair, because the axis discovery already exists and a
   *  written list of two is the thing that stops being true when the
   *  collector adds a field. Absent means the ingest's own `group`. */
  groupBy?: string;
  /** Node ids whose fold verdict is FLIPPED — an absorbed one stands alone,
   *  a loose one folds.
   *
   *  Upstream's `absorbXor*` sets, and the reason it is a flip rather than a
   *  pair of "force absorb" / "force release" lists: one list per direction
   *  cannot express "whatever the kind does, not for this node" without
   *  being rewritten every time the kind toggle moves. A flip survives the
   *  kind changing underneath it, which is what a per-node override is for.
   *
   *  Coalesce still wins: a rolled-up kind's nodes do not fold, flip or not,
   *  because their edges have to reach the rollup. */
  absorbXor?: string[];
  /** Widen the ops from the stop's own subtree to the whole field. For
   *  establishing and closing shots, which have no single subject. */
  scope?: "subtree" | "all";
}

/** Owners at or above which a satellite is a label rather than a dependency.
 *  See `GraphOps.hubAt`. */
export const DEFAULT_HUB_AT = 8;

/** Whether this ONE node folds, before the owner analysis.
 *
 *  Two decisions, in order: the kind's (absorb, then release, which wins),
 *  then the node's own flip. Exported because `lib/stopInspect.ts` has to
 *  mirror it exactly — that file derives the EXPLANATION for a verdict this
 *  file produces, and the two parting company is the loudest thing on the
 *  consequences pane. Two copies of this expression is how they would part.
 *
 *  The coalesce guard is deliberately NOT here: it is a property of the kind
 *  in the graph as a whole, applied by the callers that know the spec, and
 *  folding it in would make this function need the view ops as well. */
export function absorbsNode(id: string, kind: string, ops: GraphOps): boolean {
  const byKind =
    (ops.absorb ?? []).includes(kind as NodeKind) &&
    !(ops.release ?? []).includes(kind as NodeKind);
  // XOR, not an override pair: a flip survives the kind toggle moving
  // underneath it. See `GraphOps.absorbXor`.
  return byKind !== (ops.absorbXor ?? []).includes(id);
}

/** Resolved docking for one node. */
export interface NodeDock {
  /** Folded away — drawn as a chip on its owner's card rather than as a node
   *  of its own, and its ownership edge is not drawn. */
  docked: boolean;
  /** The single card it travels INTO while folding, or null when it has many
   *  owners and so appears as a chip on all of them. A duplicated satellite
   *  has nowhere singular to fly to, so it fades in place instead. */
  dockedTo: string | null;
}

/** Every owner of every satellite.
 *
 *  Multi-owner satellites need a decision, and it is NOT the same decision
 *  for every kind — getting this wrong either hides a real dependency or
 *  leaves the worst visual noise on screen:
 *
 *    a Volume with two owners is the interesting case, the shared hub.
 *    Folding it into one of them would quietly delete the other's dependency
 *    from the picture, so it is RELEASED (system-graph calls this an
 *    auto-release heuristic, `app.js:191-199`).
 *
 *    a Repo with a hundred owners is not a dependency at all, it is a LABEL —
 *    "this was deployed by flux". Releasing it draws one node wired to every
 *    app in the cluster: a hundred-line fan across the whole field, which is
 *    the single noisiest thing in this graph. It is DUPLICATED instead, as a
 *    chip on each owner's card, exactly as system-graph renders it.
 *
 *  So the kind decides, via `GraphOps.duplicate`, and the default for an
 *  unlisted kind is release — the option that can only ever show too much.
 *
 *  Exported for the stop inspector (`lib/stopInspect.ts`), which has to say
 *  WHY a node docked and cannot do that without the owner counts this
 *  builds. Exported rather than recomputed there on purpose: a second copy
 *  of the owner census is a second thing to keep in step with `endsOf`, and
 *  an inspector that disagrees with the renderer is worse than no inspector. */
export function ownersBySatellite(
  edges: GraphEdge[],
  dirs: Partial<Record<EdgeKind, "src" | "dst">>
): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  for (const e of edges) {
    const ends = endsOf(e, dirs);
    if (!ends) continue;
    let s = owners.get(ends.sat);
    if (!s) owners.set(ends.sat, (s = new Set()));
    s.add(ends.owner);
  }
  return owners;
}

/** Fold a stop's ops over the baseline, for nodes inside the scope only.
 *
 *  Exported for the same reason as `ownersBySatellite`: the stop inspector
 *  reports which `hubAt` and which `absorb` list a given node was judged
 *  under, and "the stop's or the baseline's" is exactly the question this
 *  function answers. `scope` is deliberately NOT part of the fold — it
 *  selects which nodes get the stop's ops at all, and is read by
 *  `resolveDocking` before this is called. */
export function effectiveFor(
  inScope: boolean,
  base: GraphOps,
  stop: GraphOps | undefined
): GraphOps {
  // Coalesce is read OUTSIDE the `inScope` branch, because it is field-wide
  // (see `GraphOps.coalesce`). An out-of-scope node is judged under the
  // baseline's absorb and the FIELD's coalesce, and saying otherwise would
  // make the inspector's explanation disagree with `resolveDocking`'s
  // verdict for every node outside a coalescing stop's subtree.
  //
  // Raw rather than through `coalesceFor`, so that `base` is returned by
  // IDENTITY when the stop declares no coalesce — which is every stop in the
  // committed tour, and what several callers memoise on.
  const coalesce = stop?.coalesce ?? base.coalesce;
  if (!stop || !inScope) {
    return coalesce === base.coalesce ? base : { ...base, coalesce };
  }
  return {
    absorb: stop.absorb ?? base.absorb,
    release: stop.release ?? base.release,
    duplicate: stop.duplicate ?? base.duplicate,
    hubAt: stop.hubAt ?? base.hubAt,
    coalesce,
    // Per-node, so it folds here with the rest of the per-node ops rather
    // than in `viewFor`.
    absorbXor: stop.absorbXor ?? base.absorbXor,
  };
}

/** The coalesce spec in force: the stop's if it declares one, else the
 *  baseline's.
 *
 *  SEPARATE from `effectiveFor` because it takes no `inScope` argument and
 *  must not. Coalesce is field-wide (see `GraphOps.coalesce`), so there is
 *  no per-node answer to give — and a function that accepted `inScope` and
 *  ignored it would invite exactly the scoped reading the transform cannot
 *  support. Returns a frozen empty object rather than undefined so callers
 *  have one shape to read. */
export function coalesceFor(
  base: GraphOps,
  stop: GraphOps | undefined
): Record<string, string | undefined> {
  return viewFor(base, stop).coalesce;
}

const NO_COALESCE: Record<string, string | undefined> = Object.freeze({});
const NONE: readonly never[] = Object.freeze([]);

/** The field-wide view operations in force. See `GraphOps.hide` for why
 *  these four are field-wide and `absorbXor` is not.
 *
 *  Each field folds stop-over-baseline INDEPENDENTLY, exactly as
 *  `effectiveFor` does for the per-node ops: a stop that hides two nodes
 *  does not thereby inherit nothing from the baseline's coalesce. */
export interface ViewOps {
  coalesce: Record<string, string | undefined>;
  hide: readonly string[];
  hideEdgeKinds: readonly EdgeKind[];
  groupBy: string | undefined;
}

export function viewFor(base: GraphOps, stop: GraphOps | undefined): ViewOps {
  return {
    coalesce: stop?.coalesce ?? base.coalesce ?? NO_COALESCE,
    hide: stop?.hide ?? base.hide ?? NONE,
    hideEdgeKinds: stop?.hideEdgeKinds ?? base.hideEdgeKinds ?? NONE,
    groupBy: stop?.groupBy ?? base.groupBy,
  };
}

/** Resolve every node's docking for one stop.
 *
 *  Pure, and a function of (nodes, edges, baseline, stop ops, scope seeds)
 *  only — no scroll position, no camera. The renderer calls this for the
 *  previous stop and for the current one and interpolates between the two
 *  results, which is what makes the change a move rather than a cut. */
export function resolveDocking(
  base: GraphOps,
  stopOps: GraphOps | undefined,
  scopeSeeds: Iterable<string>,
  nodes: Record<string, GraphNode>,
  edges: GraphEdge[],
  dirs = detectOwnership(edges, nodes)
): Map<string, NodeDock> {
  const wide = (stopOps?.scope ?? "subtree") === "all";
  const scope = wide ? null : subtreeOf(scopeSeeds, edges, dirs);
  const owners = ownersBySatellite(edges, dirs);
  const loose: NodeDock = { docked: false, dockedTo: null };

  // THE ONE PLACE absorb and coalesce meet. For the same kind, coalesce
  // wins: a coalesced kind's edges have to re-point onto its rollup, and
  // folding them into chips instead would leave the ×N node with no edges —
  // a rollup that says nothing about what uses it, which is the whole fact
  // it exists to carry. Upstream spells this `!coalesceActive(kind)` at
  // every chip site in `buildDisplay`; one branch here does for all of them.
  const coalesced = coalesceFor(base, stopOps);

  const out = new Map<string, NodeDock>();
  for (const id of Object.keys(nodes)) {
    const ops = effectiveFor(!scope || scope.has(id), base, stopOps);
    const kind = nodes[id].kind;
    const absorbed = !coalesced[kind] && absorbsNode(id, kind, ops);
    const own = owners.get(id);
    if (!absorbed || !own || own.size === 0) {
      out.set(id, loose);
      continue;
    }

    if (own.size > 1) {
      // Many owners. A hub folds into all of them at once as a chip; anything
      // else is released, because picking one owner arbitrarily would erase
      // every other node's dependency on it.
      const hub = own.size >= (ops.hubAt ?? DEFAULT_HUB_AT) || (ops.duplicate ?? []).includes(kind);
      out.set(id, hub ? { docked: true, dockedTo: null } : loose);
      continue;
    }

    // Exactly one owner: it has somewhere to fly to. If that owner is not in
    // the node set the satellite stays loose — a node docked into nothing is
    // gone from the picture, which is strictly worse than one drawn too many.
    const only = [...own][0];
    out.set(id, nodes[only] ? { docked: true, dockedTo: only } : loose);
  }
  return out;
}

/** Whether an edge should be drawn under a given docking. An edge whose
 *  satellite has folded into its owner is already represented by the chip. */
export function edgeVisible(
  e: GraphEdge,
  dock: Map<string, NodeDock>,
  dirs: Partial<Record<EdgeKind, "src" | "dst">>
): boolean {
  const ends = endsOf(e, dirs);
  if (!ends) return true;
  const d = dock.get(ends.sat);
  if (!d?.docked) return true;
  // A duplicated satellite (dockedTo null) is a chip on EVERY owner, so all
  // of its ownership edges go — that is the point of duplicating it.
  return d.dockedTo !== null && d.dockedTo !== ends.owner;
}

/* ═══════════════════════════════════════════════════════════════════════════
   COALESCE — a rollup view-transform, independent of absorb
   ═══════════════════════════════════════════════════════════════════════════

   Ported from system-graph (`demo/app.js`, the block headed "COALESCE: a
   general rollup view-transform"). The two operations are NOT the same one,
   and the header at the top of this file used to say this one was
   deliberately absent:

     absorb     a satellite folds into its OWNER's card as a chip. One node
                and one edge leave the picture, and the owner wears the fact.
                It needs an owner; without one it cannot fire.

     coalesce   for a KIND with an active AXIS, every node sharing an axis
                key MERGES into one `×N` rollup. Member edges re-point onto
                the rollup and dedup. It needs no owner at all — which is
                the whole reason the gap mattered: a namespace holding one
                Database and three replica Volumes has no App, so absorb
                correctly did nothing, and the thing that was wanted — one
                node for the three replicas with a ×3 on it — was this
                operation, which had never been ported.

   They compose. Absorbing Repo while coalescing Volume by backing class is
   a sensible picture and nothing here couples them, apart from the single
   precedence rule stated in `resolveDocking` where it is enforced.

   ── axes are DISCOVERED, not declared ────────────────────────────────────
   `availableAxes` reads the nodes of a kind and offers every categorical
   field that actually GROUPS them. That is the point of the upstream design
   and the reason it is ported rather than replaced by a written list: when
   the collector starts emitting a new attribute it becomes an axis with no
   code change here. A written list has to be edited, and the symptom of
   forgetting is a control that silently cannot express the view.
   ═══════════════════════════════════════════════════════════════════════ */

/** The axis that collapses a whole kind to one node — absorb-by-class. Not a
 *  field name: every node answers to it, so the key is constant. */
export const AXIS_ALL = "all";

/** Fields that never group usefully, so they are never offered as an axis.
 *
 *  Three sorts of thing, and the reason differs:
 *    · IDENTITY (`id`, `name`) — unique per node, so each rollup would hold
 *      one member and the transform would be a no-op with extra steps.
 *    · FREE FORM (`description`, `hosts`, `icon`) — prose and lists, which
 *      have no categorical reading.
 *    · CONTINUOUS COUNTS (`appCount`, `hostCount`, …) — numbers, where
 *      equality between two of them is an accident rather than a shared
 *      property.
 *
 *  UPSTREAM'S LIST IN FULL, plus this repo's own. Taking the union rather
 *  than translating it is the correction a probe against the live collector
 *  forced: the committed fixture's `field-allowlist` projection drops
 *  sixteen attrs, so a blocklist written against the FIXTURE looked complete
 *  and offered `capacity`, `bucketArn`, `bucketName`, `vip` and `zone` as
 *  axes the moment the dev server was pointed at the unfiltered graph —
 *  five id-like or continuous fields upstream has blocked all along. The
 *  projection is configurable and the collector's vocabulary is the thing
 *  this has to cover, so the names upstream knows about stay even where this
 *  snapshot does not emit them yet.
 *
 *  `kind` is here and not upstream because axes are discovered one kind at a
 *  time, so it is constant within every group it could make.
 *
 *  WHICH HALF OF A NODE THIS ACTUALLY GUARDS, since it is not obvious: only
 *  `attrs`. Intrinsic candidates are the written `AXIS_SEED` below, so an
 *  intrinsic `id` or `name` is excluded by never being a candidate and never
 *  reaches this set. `attrs` is a property bag the collector fills, so a key
 *  arriving there called `name` or `capacity` is the case this exists for —
 *  and the only one a test can tell apart from the two numeric bounds. */
const AXIS_BLOCKLIST = new Set([
  // identity and free form — upstream's, plus this repo's `kind`
  "id",
  "name",
  "kind",
  "description",
  "hosts",
  "host",
  "icon",
  // addresses and resource names: unique or near-unique per node
  "nfsPath",
  "nfsServer",
  "pvc",
  "vip",
  "zone",
  "publicIp",
  "publicHost",
  "bucketArn",
  "bucketName",
  // continuous counts and sizes — upstream's `capacity`/`appCount`, plus
  // the four this snapshot adds
  "capacity",
  "appCount",
  "zoneCount",
  "hostCount",
  "parts",
  "count",
  "providers",
]);

/** Preferred order for the axes worth leading with; everything else sorts
 *  after, A-Z.
 *
 *  UPSTREAM'S ORDER WITH THIS SNAPSHOT'S FIELDS INTERLEAVED, for the same
 *  reason the blocklist is a union: `storageClass`, `location`, `node` and
 *  `exposure` are not absent from the data, they are dropped by the
 *  fixture's projection — and a dev server pointed at the unfiltered graph
 *  offers all four. An order written against the fixture sorted every one of
 *  them into the A-Z tail, behind `namespace` and `group`.
 *
 *  The tail is deliberate and is upstream's: `namespace`, `group` and
 *  `gitops` are set on almost everything, so leading with them would crowd
 *  out the axis that actually distinguishes a kind. */
const AXIS_ORDER = [
  "engine",
  "storageClass",
  "backing",
  "access",
  "phase",
  "location",
  "node",
  "exposure",
  "scope",
  "tier",
  "namespace",
  "group",
  "gitops",
];

/** Intrinsic fields considered alongside every `attrs` key.
 *
 *  `attrs` is enumerated from the data and needs no list. The intrinsic
 *  fields cannot be: they are optional, so enumerating the keys actually
 *  present on each node would offer a different axis set depending on which
 *  nodes happened to carry which field. Upstream seeds the same way with its
 *  own three. */
const AXIS_SEED = ["namespace", "group", "gitops", "tier", "engine"];

/** At most this many distinct values for a field to qualify as an axis.
 *  Upstream's number. Above it the rollup is nearly one node per member,
 *  which costs the reader the ×N reading and gains nothing. */
const AXIS_MAX_KEYS = 30;

/** One node's value for an axis field, or null when it has none.
 *
 *  `attrs` first, then the intrinsic field, which is upstream's order and
 *  matters here: `engine` is top-level on this snapshot's Database nodes and
 *  inside `attrs` on system-graph's, so a port reading only one of the two
 *  would find no engine axis on one of the two datasets. */
export function axisValue(n: GraphNode, field: string): string | null {
  const bag = n.attrs as Record<string, unknown> | undefined;
  const raw =
    bag && bag[field] != null ? bag[field] : (n as unknown as Record<string, unknown>)[field];
  if (raw == null || raw === "") return null;
  return String(raw);
}

/** The rollup key a node falls into on an axis. `(none)` rather than a drop:
 *  a node with no value for the axis is still in the picture, and omitting
 *  it would make the ×N counts stop adding up to the kind. */
export function axisKeyOf(n: GraphNode, axis: string): string {
  if (axis === AXIS_ALL) return AXIS_ALL;
  return axisValue(n, axis) ?? "(none)";
}

/** An axis offered for a kind, with how many rollups it would produce. */
export interface Axis {
  field: string;
  count: number;
}

/** Every axis that actually groups this kind's nodes, best first.
 *
 *  A field qualifies when it REDUCES: at least two distinct values, and not
 *  so many that the rollup is nearly one node per member. Both bounds are
 *  upstream's, and the upper one is relative to the kind's own population
 *  (`count - 1`), so a kind with three nodes cannot offer an axis that
 *  splits it three ways.
 *
 *  UNCACHED, unlike upstream, which memoises on the kind alone. The node set
 *  is a parameter here — the trivial-case sandbox and the cluster are two
 *  graphs on one page — and a cache keyed on kind would hand one graph's
 *  axes to the other. `cardReserveFor` carries a comment about the same
 *  mistake for the same reason. */
export function availableAxes(kind: string, nodes: Record<string, GraphNode>): Axis[] {
  const of = Object.values(nodes).filter(n => n.kind === kind);
  const cand = new Set(AXIS_SEED);
  for (const n of of) if (n.attrs) for (const k of Object.keys(n.attrs)) cand.add(k);

  const axes: Axis[] = [];
  for (const field of cand) {
    if (AXIS_BLOCKLIST.has(field)) continue;
    const vals = new Set<string>();
    for (const n of of) {
      const v = axisValue(n, field);
      if (v !== null) vals.add(v);
    }
    if (vals.size >= 2 && vals.size <= Math.min(AXIS_MAX_KEYS, of.length - 1)) {
      axes.push({ field, count: vals.size });
    }
  }
  axes.sort((a, b) => {
    const ia = AXIS_ORDER.indexOf(a.field),
      ib = AXIS_ORDER.indexOf(b.field);
    if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return a.field.localeCompare(b.field);
  });
  // Collapse-to-one is always offered for a kind with anything to collapse.
  if (of.length >= 2) axes.push({ field: AXIS_ALL, count: 1 });
  return axes;
}

/** Ids of rollup nodes are prefixed, so a rollup can be told from a snapshot
 *  node without a second lookup — including by the hover readout, which
 *  would otherwise report an id the snapshot does not contain and read as a
 *  bug in the ingest. */
export const ROLLUP_PREFIX = "coalesce:";
export const rollupIdFor = (kind: string, key: string) => `${ROLLUP_PREFIX}${kind}:${key}`;
export const isRollupId = (id: string) => id.startsWith(ROLLUP_PREFIX);

/** One rollup and what it stands for. */
export interface Rollup {
  id: string;
  /** The kind whose nodes were merged. The rollup node carries it too, so
   *  colour, radius and altitude come out the same as its members' did. */
  kind: string;
  axis: string;
  /** The shared axis value, as `axisKeyOf` produced it. */
  key: string;
  /** The snapshot ids this stands for, sorted. */
  members: string[];
}

/** A graph with some kinds rolled up. Structurally a `FieldGraph`, so the
 *  field builder, `resolveDocking` and the inspector all take it with no
 *  adaptation and no knowledge that coalesce exists. */
export interface CoalescedGraph {
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
  /** Snapshot id -> the rollup that swallowed it. Empty when nothing
   *  coalesced, which is also when `nodes` and `edges` are the inputs. */
  rollupOf: ReadonlyMap<string, string>;
  /** The rollups, in id order. */
  rollups: Rollup[];
}

/** Which axis each kind is rolled up by. A kind absent, or mapped to an
 *  empty string, is EXPANDED. That is the default for every kind, exactly as
 *  upstream, so a configuration declaring no coalesce draws the graph that
 *  was drawn before this operation existed. */
export type CoalesceSpec = Readonly<Record<string, string | undefined>>;

/** Merge every coalesced kind into `×N` rollups and re-point its edges.
 *
 *  The order of the two halves is the whole transform:
 *
 *    1. group each coalesced kind's nodes by axis key and replace them with
 *       one rollup node per key;
 *    2. re-point every edge whose end was swallowed, DROP the self-loops
 *       that creates, and dedup what is left.
 *
 *  Step 2's two subtractions are both necessary and they are different. A
 *  self-loop appears when both ends landed in the same rollup — three
 *  replicas of one database talking to each other become one node talking to
 *  itself, which is not a relationship. A duplicate appears when several
 *  member edges land on the same (src, dst, kind) — three apps each owning
 *  one of three coalesced volumes become one edge, which is the reading the
 *  rollup is for. Keeping either would draw a fan onto the node whose entire
 *  purpose is to have replaced the fan.
 *
 *  Pure, and a function of (spec, nodes, edges) only. Returns its INPUTS by
 *  identity when nothing coalesces, so a caller can memoise on identity and
 *  so the no-coalesce path cannot differ from the pre-coalesce one. */
export function coalesceGraph(
  spec: CoalesceSpec,
  nodes: Record<string, GraphNode>,
  edges: GraphEdge[]
): CoalescedGraph {
  const active = Object.entries(spec).filter((e): e is [string, string] => !!e[1]);
  if (!active.length) return { nodes, edges, rollupOf: new Map(), rollups: [] };

  const rollupOf = new Map<string, string>();
  const byRollup = new Map<string, Omit<Rollup, "id">>();
  for (const [kind, axis] of active) {
    const candidates = Object.values(nodes).filter(node => node.kind === kind);
    for (const [key, members] of coalesceBuckets(candidates, node => axisKeyOf(node, axis))) {
      // A single member keeps its identity. The axis still disables docking.
      if (members.length < 2) continue;
      const id = rollupIdFor(kind, key);
      for (const node of members) rollupOf.set(node.id, id);
      byRollup.set(id, { kind, axis, key, members: members.map(node => node.id) });
    }
  }
  if (!byRollup.size) return { nodes, edges, rollupOf: new Map(), rollups: [] };

  const rollups: Rollup[] = [...byRollup.entries()]
    .map(([id, g]) => ({ ...g, id, members: g.members.slice().sort() }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const out: Record<string, GraphNode> = {};
  for (const n of Object.values(nodes)) if (!rollupOf.has(n.id)) out[n.id] = n;
  for (const r of rollups) out[r.id] = rollupNode(r, nodes);

  // Applied to BOTH ends independently, so an edge between two coalesced
  // kinds re-points at both. A one-sided remap leaves an edge pointing at a
  // node that is no longer in the graph.
  const remap = (id: string) => rollupOf.get(id) ?? id;
  const seen = new Set<string>();
  const nextEdges: GraphEdge[] = [];
  for (const e of edges) {
    const src = remap(e.src),
      dst = remap(e.dst);
    if (src === dst) continue; // self-loop, see above
    const key = `${src}|${dst}|${e.kind}`;
    if (seen.has(key)) continue; // duplicate, see above
    seen.add(key);
    // The ORIGINAL edge object when neither end moved, so an uncoalesced
    // kind's edges keep their `routes`/`attrs` and their identity.
    nextEdges.push(src === e.src && dst === e.dst ? e : { ...e, src, dst });
  }

  return { nodes: out, edges: nextEdges, rollupOf, rollups };
}

/** The `×N` node a rollup draws as.
 *
 *  `name` carries the count because the renderer draws `label` and nothing
 *  else: there is no count channel on a `SceneNode`, and adding one would
 *  put the same number in two places and let them disagree.
 *
 *  `group`, `namespace` and `tier` are taken from the members only when they
 *  AGREE. A rollup spanning two namespaces belongs to neither, and claiming
 *  one of them would place it inside a fence it is not a member of. */
function rollupNode(r: Rollup, nodes: Record<string, GraphNode>): GraphNode {
  const members = r.members.map(id => nodes[id]);
  const unanimous = <T>(pick: (n: GraphNode) => T): T | undefined => {
    const first = pick(members[0]);
    return members.every(m => pick(m) === first) ? first : undefined;
  };
  return {
    id: r.id,
    kind: r.kind,
    name: `${r.key} ×${r.members.length}`,
    group: unanimous(m => m.group) ?? `⊕ ${r.kind}`,
    namespace: unanimous(m => m.namespace),
    tier: unanimous(m => m.tier),
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE VIEW PIPELINE — one order, applied once, by every surface
   ═══════════════════════════════════════════════════════════════════════════

   Four transforms turn the snapshot into the graph a surface actually draws,
   and the ORDER is not free. Each step's output is the next step's input, and
   two surfaces applying them in different orders would draw different
   pictures from one configuration — which is the class of bug this repo
   keeps paying for, so there is one function and both callers use it.

     1. HIDE NODES      first, so a hidden node joins no rollup and is in no
                        ×N count. Upstream hides first for the same reason
                        (`buildDisplay` skips `hidden.has(n.id)` inside its
                        coalesce grouping).
     2. HIDE EDGE KINDS after the nodes, because hiding nodes already removed
                        edges; doing it the other way round would count the
                        same edge twice in the readout.
     3. REGROUP         before coalesce, so a rollup inherits the REGROUPED
                        group from its members. After it, a rollup would
                        carry a group from a dimension nothing else is using.
     4. COALESCE        last, because it is the only step that invents nodes,
                        and every earlier step is about the snapshot's own.
   ═══════════════════════════════════════════════════════════════════════ */

/** The graph a surface draws, and what the four steps removed getting there.
 *
 *  The counts are not diagnostics for their own sake: upstream's panel shows
 *  "hidden: N · show all", and a hide with no readout is an operation whose
 *  only evidence is a node that is missing — indistinguishable from an
 *  ingest that dropped it. */
export interface PreparedGraph extends CoalescedGraph {
  /** Ids actually removed by `hide` — asked-for ids that were present. An
   *  id in `hide` that the snapshot does not hold is not reported as hidden,
   *  because nothing was. */
  hidden: string[];
  /** Edges removed by `hideEdgeKinds`. Not by hiding nodes: those two have
   *  different fixes, and one number for both says neither. */
  edgesHidden: number;
  /** The field `groupBy` clustered by, or null for the ingest's own group. */
  groupedBy: string | null;
}

export function prepareGraph(
  base: GraphOps,
  stopOps: GraphOps | undefined,
  nodes: Record<string, GraphNode>,
  edges: GraphEdge[]
): PreparedGraph {
  const view = viewFor(base, stopOps);

  // 1 — hide nodes, and every edge that touches one. An edge to a node that
  // is gone is the `dangling` condition, which the inspector shouts about;
  // producing it here would be shouting about our own output.
  let nextNodes = nodes,
    nextEdges = edges;
  const hidden: string[] = [];
  if (view.hide.length) {
    const drop = new Set(view.hide);
    nextNodes = {};
    for (const n of Object.values(nodes)) {
      if (drop.has(n.id)) hidden.push(n.id);
      else nextNodes[n.id] = n;
    }
    nextEdges = edges.filter(e => !drop.has(e.src) && !drop.has(e.dst));
  }

  // 2 — hide edge kinds. The node set is untouched: see `hideEdgeKinds`.
  let edgesHidden = 0;
  if (view.hideEdgeKinds.length) {
    const drop = new Set<string>(view.hideEdgeKinds);
    const kept = nextEdges.filter(e => !drop.has(e.kind));
    edgesHidden = nextEdges.length - kept.length;
    nextEdges = kept;
  }

  // 3 — regroup. `group` is required on a `GraphNode`, so a node with no
  // value for the axis gets `(none)` rather than an empty cluster name, the
  // same fallback `axisKeyOf` uses — one answer to "this node has no value
  // for that field", in one place.
  const groupedBy = view.groupBy ?? null;
  if (groupedBy) {
    const out: Record<string, GraphNode> = {};
    for (const n of Object.values(nextNodes)) {
      out[n.id] = { ...n, group: axisKeyOf(n, groupedBy) };
    }
    nextNodes = out;
  }

  // 4 — coalesce.
  const rolled = coalesceGraph(view.coalesce, nextNodes, nextEdges);
  return { ...rolled, hidden, edgesHidden, groupedBy };
}

/** A stop's scope seeds, translated through everything `prepareGraph` did.
 *
 *  Two corrections, and they are different: a seed whose node was swallowed
 *  moves onto its rollup, and a seed whose node was HIDDEN is dropped —
 *  there is nothing left to seed a subtree from, and keeping it would grow a
 *  subtree containing one id that is not a node. */
export function prepareSeeds(seeds: Iterable<string>, prepared: PreparedGraph): string[] {
  return remapSeeds(seeds, prepared.rollupOf).filter(id => prepared.nodes[id]);
}

/** Resolve a static graph once for its renderer and diagnostics. */
export function resolveView(
  graph: { nodes: Record<string, GraphNode>; edges: readonly GraphEdge[] },
  base: GraphOps,
  ops: GraphOps | undefined,
  sourceSeeds: readonly string[]
) {
  const view = prepareGraph(base, ops, graph.nodes, [...graph.edges]);
  const seeds = prepareSeeds(sourceSeeds, view);
  const dirs = detectOwnership(view.edges, view.nodes);
  const dock = resolveDocking(base, ops, seeds, view.nodes, view.edges, dirs);
  return { view, seeds, dirs, dock };
}

/** Scope seeds translated through a coalesce.
 *
 *  A stop seeds its subtree with snapshot ids. After a coalesce some of
 *  those ids are no longer nodes, so a seed naming one would grow an empty
 *  subtree and the stop's ops would silently reach nothing — the same
 *  failure `opsReachNothing` exists to shout about, arriving by a route that
 *  is not the author's fault. Remapped rather than dropped: the rollup IS
 *  the seed now. */
export function remapSeeds(
  seeds: Iterable<string>,
  rollupOf: ReadonlyMap<string, string>
): string[] {
  const out = new Set<string>();
  for (const s of seeds) out.add(rollupOf.get(s) ?? s);
  return [...out];
}
