type NodeKind = GraphNode["kind"];
import type { EdgeKind, GraphEdge, GraphNode } from "./graphModel";
import type { CompiledStop } from "./tourModel";
import {
  AXIS_ALL,
  DEFAULT_HUB_AT,
  absorbsNode,
  availableAxes,
  detectOwnership,
  edgeVisible,
  effectiveFor,
  endsOf,
  ownersBySatellite,
  resolveView,
  subtreeOf,
  type Axis,
  type GraphOps,
  type NodeDock,
} from "./graphOps";

/* ═══════════════════════════════════════════════════════════════════════════
   STOP INSPECTION — what a tour stop resolves to, and why
   ═══════════════════════════════════════════════════════════════════════════

   `resolveDocking` answers "is this node drawn". It does not answer "why
   not", and the difference between those two questions is how a stop shipped
   rendering four unconnected dots under a card describing four cooperating
   layers. The verdict was correct; nobody had any way to see that the four
   nodes carry no edge of any kind in the snapshot, so there was nothing to
   fold and nothing to draw.

   So this module takes the SHIPPING verdict and attributes it. Everything
   here is a derivation from (nodes, edges, baseline ops, stop ops) — no
   counts, no kind names and no namespace names are written down, because the
   ingest's scrubbing is configurable and every one of those is about to
   change.

   WHO READS THIS NOW. It was written for the `/stops` route, which is gone:
   its per-instance tables were correct and unreadable at 346 nodes, where
   one repo with 114 owners produced 114 rows carrying the identical
   sentence. The ATTRIBUTION was never the problem — the presentation was.
   So this file is unchanged and the configurator overlay reads it through
   `lib/tourConsequences.ts`, which groups the same facts by cause.

   ── the one rule this file must obey ─────────────────────────────────────
   The verdict is `resolveDocking`'s, never this file's. `reasonFor` below
   derives an EXPLANATION and the explanation carries an implied verdict;
   `explainNode` compares the two and raises `disagrees` when they differ.
   A view that models the rules instead of running them agrees with the
   renderer right up to the moment that matters, so the disagreement is
   surfaced rather than assumed away.
   ═══════════════════════════════════════════════════════════════════════ */

/** The graph a stop is resolved against. Defaults to the loaded snapshot;
 *  parameterised so the tests work on a graph small enough to reason about. */
export interface Graph {
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
}

/** Why a node is, or is not, drawn as a node of its own.
 *
 *  The first six keep it drawn, the last two fold it away. They are mutually
 *  exclusive and ordered the way `resolveDocking` tests them. */
export type NodeReason =
  /** Its kind is rolled up, so it is a node by construction: a coalesced
   *  kind's edges re-point onto its rollup instead of folding into chips.
   *  Tested FIRST, because that is where `resolveDocking` tests it. */
  | { why: "coalesced"; axis: string }
  /** Its kind is not in the `absorb` list in force. Apps, mostly. */
  | { why: "not-absorbed" }
  /** Its kind is absorbed AND released; `release` is applied last and wins. */
  | { why: "released-by-rule" }
  /** A per-node override flipped it out of its kind's fold. The reason is
   *  reported ahead of the kind's own lists when a flip is in play, because
   *  the flip is what decided and the lists are then background. */
  | { why: "released-by-node" }
  /** Absorbed kind, but nothing in the snapshot owns it — there is no card
   *  to fold into. The interesting case: it looks like a rule failing and is
   *  a missing edge. */
  | { why: "no-owner" }
  /** Its single owner is not in the node set, so folding would delete it. */
  | { why: "owner-absent"; owner: string }
  /** Several owners but fewer than `hubAt`: released, because folding into
   *  one of them would erase every other owner's dependency on it. */
  | { why: "shared-below-hub"; owners: number; hubAt: number }
  /** Exactly one owner: folded into that card as a chip. */
  | { why: "chip"; into: string }
  /** A label rather than a dependency — a chip on every owner at once. */
  | { why: "chip-everywhere"; owners: number; hubAt: number; byDuplicate: boolean };

/** The docking a reason implies, for cross-checking against the real one. */
export function impliedDock(r: NodeReason): NodeDock {
  if (r.why === "chip") return { docked: true, dockedTo: r.into };
  if (r.why === "chip-everywhere") return { docked: true, dockedTo: null };
  return { docked: false, dockedTo: null };
}

/** Attribute one node's docking, given the ops actually in force for it.
 *
 *  Mirrors `resolveDocking`'s branch order deliberately — same tests, same
 *  sequence — so that a change to one shows up as a `disagrees` row rather
 *  than as a quietly wrong explanation. */
export function reasonFor(
  id: string,
  nodes: Record<string, GraphNode>,
  owners: Map<string, Set<string>>,
  ops: GraphOps
): NodeReason {
  const kind = nodes[id].kind;
  const axis = ops.coalesce?.[kind];
  // First, mirroring `resolveDocking`'s own order: coalesce wins over absorb
  // for the same kind, so a rolled-up kind never reaches the absorb tests.
  if (axis) return { why: "coalesced", axis };
  const absorb = ops.absorb ?? [];
  const release = ops.release ?? [];
  // The verdict itself comes from `absorbsNode`, the function
  // `resolveDocking` calls, rather than from a second copy of the
  // expression. What is derived here is only WHY it came out that way — and
  // the per-node flip is reported before the kind's lists, because when a
  // flip is in play it is the thing that decided.
  const folds = absorbsNode(id, kind, ops);
  const flipped = (ops.absorbXor ?? []).includes(id);
  if (!folds) {
    if (flipped) return { why: "released-by-node" };
    if (absorb.includes(kind) && release.includes(kind)) {
      return { why: "released-by-rule" };
    }
    return { why: "not-absorbed" };
  }

  const own = owners.get(id);
  if (!own || own.size === 0) return { why: "no-owner" };

  if (own.size > 1) {
    const hubAt = ops.hubAt ?? DEFAULT_HUB_AT;
    const byDuplicate = (ops.duplicate ?? []).includes(kind);
    return own.size >= hubAt || byDuplicate
      ? { why: "chip-everywhere", owners: own.size, hubAt, byDuplicate }
      : { why: "shared-below-hub", owners: own.size, hubAt };
  }

  const only = [...own][0];
  return nodes[only] ? { why: "chip", into: only } : { why: "owner-absent", owner: only };
}

/** One row of the node table. */
export interface NodeRow {
  node: GraphNode;
  /** The authoritative verdict, from `resolveDocking`. */
  dock: NodeDock;
  reason: NodeReason;
  /** True when `reason` and `dock` do not agree — a bug in this file or a
   *  change in `resolveDocking`, and either way not something to paper over. */
  disagrees: boolean;
  /** Inside the stop's scoped subtree, and so judged under the stop's ops
   *  rather than the baseline's. Always true when `scope: "all"`. */
  inScope: boolean;
  /** Ops this node was actually judged under. */
  ops: GraphOps;
  /** Owners of this node, across the whole edge set. */
  owners: string[];
  /** Edges of ANY kind touching this node. Zero means the snapshot holds no
   *  relationship for it at all — it can only ever be a lone dot. */
  degree: number;
}

export function explainNode(
  id: string,
  g: Graph,
  owners: Map<string, Set<string>>,
  degrees: Map<string, number>,
  base: GraphOps,
  stopOps: GraphOps | undefined,
  inScope: boolean,
  dock: Map<string, NodeDock>
): NodeRow {
  const ops = effectiveFor(inScope, base, stopOps);
  const reason = reasonFor(id, g.nodes, owners, ops);
  const actual = dock.get(id) ?? { docked: false, dockedTo: null };
  const implied = impliedDock(reason);
  return {
    node: g.nodes[id],
    dock: actual,
    reason,
    disagrees: implied.docked !== actual.docked || implied.dockedTo !== actual.dockedTo,
    inScope,
    ops,
    owners: [...(owners.get(id) ?? [])],
    degree: degrees.get(id) ?? 0,
  };
}

/** Why an edge is, or is not, drawn. */
export type EdgeReason =
  /** Not an ownership edge, so docking has no opinion: always drawn. */
  | { why: "not-ownership" }
  /** Its satellite stands alone, so the edge is the only thing carrying the
   *  relationship and is drawn. */
  | { why: "satellite-loose" }
  /** The satellite folded into THIS edge's owner; the chip on that card is
   *  now what the edge was saying. */
  | { why: "folded-into-owner"; owner: string }
  /** The satellite is a chip on every owner, so all of its edges go. */
  | { why: "folded-everywhere" }
  /** The satellite folded into a DIFFERENT owner's card than this edge's,
   *  so this edge survives and points at a node that is no longer there.
   *
   *  NOT REACHABLE under today's `resolveDocking`: a satellite docks to a
   *  single owner only when it HAS a single owner, and a multi-owner one
   *  docks to null. `edgeVisible` nonetheless draws this case, so the
   *  explanation covers it rather than asserting it away — but no test
   *  exercises it, and a mutation to the branch below survives. Said here
   *  rather than left to be rediscovered. */
  | { why: "folded-elsewhere"; into: string };

export interface EdgeRow {
  edge: GraphEdge;
  /** Satellite and owner ends, or null for a non-ownership edge. */
  ends: { sat: string; owner: string } | null;
  drawn: boolean;
  reason: EdgeReason;
  /** Both ends inside the stop's frame, as opposed to one end leaving it. */
  inside: boolean;
}

export function explainEdge(
  e: GraphEdge,
  dirs: Partial<Record<EdgeKind, "src" | "dst">>,
  dock: Map<string, NodeDock>,
  frame: Set<string>
): EdgeRow {
  const ends = endsOf(e, dirs);
  const drawn = edgeVisible(e, dock, dirs);
  const inside = frame.has(e.src) && frame.has(e.dst);
  let reason: EdgeReason;
  if (!ends) reason = { why: "not-ownership" };
  else {
    const d = dock.get(ends.sat);
    if (!d?.docked) reason = { why: "satellite-loose" };
    else if (d.dockedTo === null) reason = { why: "folded-everywhere" };
    else if (d.dockedTo === ends.owner) reason = { why: "folded-into-owner", owner: ends.owner };
    else reason = { why: "folded-elsewhere", into: d.dockedTo };
  }
  return { edge: e, ends, drawn, reason, inside };
}

/** Everything one stop resolves to. */
export interface StopReport {
  stop: CompiledStop;
  /** The nodes the stop's card is ABOUT: its namespace's members, its one
   *  node, or the whole field for an establishing shot. Empty for an aside,
   *  which has no target in the topology at all. */
  subject: string[];
  /** `subject` closed under ownership — the set the stop's ops reach. */
  frame: Set<string>;
  /** True when the stop widens its ops to the whole field. */
  wide: boolean;
  /** One row per node in `frame`, ordered as `frame` was built. */
  nodes: NodeRow[];
  /** Every edge with at least one end in `frame`. */
  edges: EdgeRow[];
  /** The ops in force for the in-scope part of the frame. Equal to `base`
   *  when the stop sets none, or when it sets some that reach nothing. */
  effective: GraphOps;
  /** The stop declares ops and NOT ONE node is in their scope, so they
   *  change nothing. The way to author that by accident is to put ops on an
   *  "all" stop without `scope: "all"`: "all" seeds no subtree, so a stop's
   *  ops have nowhere to land. Loud rather than silent. */
  opsReachNothing: boolean;
  /** Ids pulled into the frame by an edge but carrying no node record —
   *  edges referring to something the snapshot does not contain. The third
   *  answer to "where did that node go": it was never here. */
  dangling: string[];
}

/** Degrees over EVERY edge kind, not just ownership kinds.
 *
 *  The distinction is the whole point: a node with ownership edges that all
 *  folded is explained by a rule, and a node with no edges whatsoever is
 *  explained by the snapshot. Counting only ownership edges would report
 *  both as zero and hide the difference. */
export function degreesOf(edges: GraphEdge[]): Map<string, number> {
  const d = new Map<string, number>();
  const bump = (id: string) => d.set(id, (d.get(id) ?? 0) + 1);
  for (const e of edges) {
    bump(e.src);
    bump(e.dst);
  }
  return d;
}

/** The nodes a stop's card speaks for.
 *
 *  Namespace and node stops reuse `scopeSeeds`, which `planTour` already
 *  computed and the renderer already passes to `resolveDocking` — taking it
 *  from there rather than re-deriving it is what guarantees this view and
 *  the renderer scope identically. "all" has no seeds (its ops are field-
 *  wide or absent) but its subject is everything; an aside has neither. */
export function subjectOf(
  stop: CompiledStop,
  nodes: Record<string, GraphNode>,
  /** The seeds to use, which are the stop's own UNLESS a coalesce has moved
   *  some of them onto a rollup. Defaulted to the stop's so every existing
   *  caller is unaffected. */
  seeds: readonly string[] = stop.scopeSeeds
): string[] {
  if (stop.aside) return [];
  if (stop.ns !== null || stop.nodeId !== null) return [...seeds];
  return Object.keys(nodes);
}

export function inspectStop(
  stop: CompiledStop,
  base: GraphOps,
  stopOps: GraphOps | undefined,
  graph: Graph
): StopReport {
  return inspectView(stop, base, stopOps, resolveView(graph, base, stopOps, stop.scopeSeeds));
}

export function inspectView(
  stop: CompiledStop,
  base: GraphOps,
  stopOps: GraphOps | undefined,
  { view: g, seeds, dirs, dock }: ReturnType<typeof resolveView>
): StopReport {
  const owners = ownersBySatellite(g.edges, dirs);
  const degrees = degreesOf(g.edges);
  const wide = (stopOps?.scope ?? "subtree") === "all";

  const subject = subjectOf(stop, g.nodes, seeds);
  // `subtreeOf` seeds the output with its seeds, so this is subject ∪ owned.
  // An "all" or aside stop has no seeds; for "all" the frame is the field,
  // for an aside it is empty, and neither is a special case in the ops —
  // only in what there is to look at.
  const frame =
    stop.ns !== null || stop.nodeId !== null ? subtreeOf(subject, g.edges, dirs) : new Set(subject);

  // Scope membership is `resolveDocking`'s, recomputed from the same seeds.
  const scope = wide ? null : subtreeOf(seeds, g.edges, dirs);
  const inScope = (id: string) => !scope || scope.has(id);

  const real = [...frame].filter(id => g.nodes[id]);
  // Subject first, then what the subject owns; each half by id. The subject
  // is what the card is about, so it belongs at the top of the table.
  const subjectSet = new Set(subject);
  real.sort((a, b) => Number(subjectSet.has(b)) - Number(subjectSet.has(a)) || a.localeCompare(b));

  const anyInScope = real.some(inScope);

  return {
    stop,
    subject,
    frame,
    wide,
    nodes: real.map(id => explainNode(id, g, owners, degrees, base, stopOps, inScope(id), dock)),
    edges: g.edges
      .filter(e => frame.has(e.src) || frame.has(e.dst))
      .map(e => explainEdge(e, dirs, dock, frame)),
    effective: effectiveFor(anyInScope, base, stopOps),
    opsReachNothing: stopOps !== undefined && !anyInScope,
    dangling: [...frame].filter(id => !g.nodes[id]),
  };
}

/* ─────────────────────────────────────────────────────────────────────────
   HEADLINE NUMBERS — the scannable row, one per stop

   This is the part that would have caught the four dots. A table of eleven
   rows in which one reads "4 nodes, 0 edges present" says the thing that
   eleven paragraphs of prose did not.
   ───────────────────────────────────────────────────────────────────────── */

export interface StopTally {
  nodes: number;
  drawn: number;
  docked: number;
  /** Nodes in the frame with no edge of ANY kind in the snapshot. */
  isolated: number;
  /** Edges with both ends in the frame. */
  inside: number;
  insideDrawn: number;
  /** Edges with exactly one end in the frame. */
  crossing: number;
  crossingDrawn: number;
  /** Rows where the explanation and the verdict disagree. Must be 0. */
  disagreements: number;
  byKind: Record<string, number>;
  byEdgeKind: Record<string, number>;
}

export function tally(r: StopReport): StopTally {
  const byKind: Record<string, number> = {};
  const byEdgeKind: Record<string, number> = {};
  let drawn = 0,
    docked = 0,
    isolated = 0,
    disagreements = 0;
  for (const row of r.nodes) {
    byKind[row.node.kind] = (byKind[row.node.kind] ?? 0) + 1;
    if (row.dock.docked) docked++;
    else drawn++;
    if (row.degree === 0) isolated++;
    if (row.disagrees) disagreements++;
  }
  let inside = 0,
    insideDrawn = 0,
    crossing = 0,
    crossingDrawn = 0;
  for (const row of r.edges) {
    byEdgeKind[row.edge.kind] = (byEdgeKind[row.edge.kind] ?? 0) + 1;
    if (row.inside) {
      inside++;
      if (row.drawn) insideDrawn++;
    } else {
      crossing++;
      if (row.drawn) crossingDrawn++;
    }
  }
  return {
    nodes: r.nodes.length,
    drawn,
    docked,
    isolated,
    inside,
    insideDrawn,
    crossing,
    crossingDrawn,
    disagreements,
    byKind,
    byEdgeKind,
  };
}

/* ─────────────────────────────────────────────────────────────────────────
   WHAT AN OP MATCHED — the counts behind "I ticked a box and nothing moved"

   `tally` says how many nodes folded. It cannot say whether the absorb list
   in force even NAMED a kind that is here, and that distinction is the whole
   of a defect this surface had: the operator ticked "absorb: Database" on a
   namespace holding one Database and three Volumes, nothing folded — which
   was correct, a Database folds into the App that owns it and that namespace
   has no App — and the pane said "nothing is hidden here · every node and
   edge is drawn". Correct, and silent about the one thing being asked.

   A matched-but-unfolded count is the answer, per kind, with the reason that
   accounts for most of it. "Database: 1 matched, 0 folded (no ownership edge
   names an owner)" is a sentence the operator can act on; the absence of a
   line is not.
   ───────────────────────────────────────────────────────────────────────── */

/** What the absorb list in force matched in this frame, for one kind. */
export interface KindEffect {
  kind: string;
  /** Nodes of this kind in the frame whose ops name the kind as absorbed.
   *
   *  Counted from `row.ops`, the ops the node was actually JUDGED under,
   *  rather than from `r.effective`. The two agree for every stop shape
   *  `inspectStop` can build today — it grows the frame from the same seeds
   *  as the scope, so frame and scope are one set — and `tourConsequences`'s
   *  test pins that invariant and says so. This read is the one that cannot
   *  be wrong if the invariant goes: a frame wider than its scope would make
   *  one effective list describe nodes it did not judge, and the symptom
   *  would be a quiet miscount. */
  matched: number;
  /** How many of those actually folded. */
  folded: number;
  /** The reason accounting for the most unfolded matches, or null when
   *  nothing was left unfolded. */
  why: NodeReason["why"] | null;
  /** A row carrying that reason, so a caller can quote its numbers without
   *  re-deriving them. The FIRST such row in report order, which is subject
   *  first then by id — stable across re-resolutions. */
  sample: NodeRow | null;
}

/** Per-kind match and fold counts, kinds in A-Z order.
 *
 *  Only kinds the absorb list actually matched appear. A kind that is in the
 *  list and has no nodes here is not a surprise worth a line — the surprise
 *  is a kind that is here, was named, and did not move. */
export function kindEffects(r: StopReport): KindEffect[] {
  const by = new Map<
    string,
    {
      matched: number;
      folded: number;
      reasons: Map<NodeReason["why"], NodeRow>;
      counts: Map<NodeReason["why"], number>;
    }
  >();
  for (const row of r.nodes) {
    if (!(row.ops.absorb ?? []).includes(row.node.kind)) continue;
    let e = by.get(row.node.kind);
    if (!e)
      by.set(
        row.node.kind,
        (e = {
          matched: 0,
          folded: 0,
          reasons: new Map(),
          counts: new Map(),
        })
      );
    e.matched++;
    if (row.dock.docked) {
      e.folded++;
      continue;
    }
    const w = row.reason.why;
    e.counts.set(w, (e.counts.get(w) ?? 0) + 1);
    if (!e.reasons.has(w)) e.reasons.set(w, row);
  }
  return [...by.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([kind, e]) => {
      // Biggest cause first; ties go to the one seen first, which is report
      // order rather than Map iteration luck.
      let why: NodeReason["why"] | null = null,
        best = 0;
      for (const [w, n] of e.counts)
        if (n > best) {
          best = n;
          why = w;
        }
      return {
        kind,
        matched: e.matched,
        folded: e.folded,
        why,
        sample: why === null ? null : (e.reasons.get(why) ?? null),
      };
    });
}

/* ─────────────────────────────────────────────────────────────────────────
   DSL — what to paste back into `planTour.ts`
   ───────────────────────────────────────────────────────────────────────── */

/** Field order as `GraphOps` declares it, so the emitted object reads the
 *  way the hand-written ones in `planTour.ts` do. */
const OPS_FIELDS = [
  "absorb",
  "release",
  "duplicate",
  "absorbXor",
  "coalesce",
  "groupBy",
  "hide",
  "hideEdgeKinds",
  "hubAt",
  "scope",
] as const;

/** A stop's `ops` as a line of TypeScript, pasteable with no editing.
 *
 *  Emits ONLY the keys the stop actually sets. That is not tidiness: a stop
 *  declares what differs from the baseline and inherits the rest, so pinning
 *  a field the stop never set would freeze it against a later change to
 *  `TOUR.ops` — which is the mechanism by which an "inherit" quietly becomes
 *  a divergence. Returns null when there is nothing to paste.
 *
 *  AN EMPTY LIST IS A SETTING, NOT AN ABSENCE, and is emitted as `[]`.
 *  `effectiveFor` folds with `stop.absorb ?? base.absorb`, so `[]` means
 *  "absorb nothing here" and `undefined` means "inherit" — two different
 *  pictures. Omitting `[]` as if it were empty produced DSL that pasted back
 *  as the baseline: the view showed every satellite released and the line it
 *  offered to paste re-folded them all. The only test that failed to catch
 *  it was the one asserting the wrong thing. */
export function opsToDsl(ops: GraphOps): string | null {
  const parts: string[] = [];
  for (const f of OPS_FIELDS) {
    const v = ops[f];
    if (v === undefined) continue;
    parts.push(
      Array.isArray(v)
        ? `${f}: [${v.map(k => JSON.stringify(k)).join(", ")}]`
        : `${f}: ${JSON.stringify(v)}`
    );
  }
  return parts.length ? `ops: { ${parts.join(", ")} },` : null;
}

/** Every node kind present in a graph, sorted. The absorb/release/duplicate
 *  controls are built from this rather than from a written list, because the
 *  ingest decides what kinds exist and that is being made configurable. */
export function kindsIn(nodes: Record<string, GraphNode>): NodeKind[] {
  return [...new Set(Object.values(nodes).map(n => n.kind))].sort() as NodeKind[];
}

/** Every edge kind PRESENT in a graph, sorted. The edge-visibility toggles
 *  are built from this and not from `EDGE_KINDS`, for the reason `kindsIn`
 *  exists: the declared union is the wire contract and holds kinds this
 *  snapshot never emits, so a control built from it would offer toggles that
 *  cannot change the picture. */
export function edgeKindsIn(edges: readonly GraphEdge[]): EdgeKind[] {
  return [...new Set(edges.map(e => e.kind))].sort() as EdgeKind[];
}

/** Axes offered for the CLUSTERING dimension — those that group the whole
 *  node set rather than one kind.
 *
 *  `availableAxes` discovers per kind, which is right for coalesce (a rollup
 *  is per kind) and wrong here: clustering applies to everything at once, so
 *  the axis has to be one every node can answer. Derived by treating the
 *  whole set as one pseudo-kind, which is what `availableAxes` does when
 *  every node matches. */
export function groupAxesIn(nodes: Record<string, GraphNode>): Axis[] {
  // One synthetic kind, so the discovery runs over the whole set. The nodes
  // are not mutated — a shallow copy per node with the kind replaced. `kind`
  // is in the axis blocklist, so inventing a value for it here cannot leak
  // into the result.
  const asOne: Record<string, GraphNode> = {};
  for (const n of Object.values(nodes)) asOne[n.id] = { ...n, kind: ONE_KIND };
  // `all` is meaningless as a clustering dimension — one cluster holding
  // everything is the same picture with a fence round it — so it is dropped
  // rather than offered and ignored.
  return availableAxes(ONE_KIND, asOne).filter(a => a.field !== AXIS_ALL);
}

const ONE_KIND = "*";

/** The largest owner count in a graph — the smallest `hubAt` at which every
 *  satellite is below the threshold. The slider's range comes from this so
 *  that it can always be dragged past the biggest hub in the data. */
export function maxOwnerCount(g: Graph): number {
  const owners = ownersBySatellite(g.edges, detectOwnership(g.edges, g.nodes));
  let max = 0;
  for (const s of owners.values()) if (s.size > max) max = s.size;
  return max;
}
