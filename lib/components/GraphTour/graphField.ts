import type { GraphEdge, GraphNode } from "./graphModel";
import { HUE, RADIUS, type RGB } from "./graphScene";
import type { LayoutGroup, LayoutStrategy } from "./layouts";

/* ═══════════════════════════════════════════════════════════════════════════
   THE FIELD — grouping, bucketing and placement, for any graph
   ═══════════════════════════════════════════════════════════════════════════

   Lifted out of `PlanView`, where it read the `cluster` module directly and
   so could only ever build one field. Parameterising it over (nodes, edges)
   is what lets the configurator point at a second dataset — and the SIX
   TRIVIAL CASES are the reason that matters: the same renderer, the same
   camera and the same consequences pane working on three nodes and on 346
   means the small cases genuinely predict the big ones instead of merely
   claiming to. A rule you can watch decide on four nodes is a rule you can
   trust at 346.

   GROUPING AND BUCKETING HAPPEN HERE, once, for every strategy. They come
   from the data rather than from a taste about arrangement, and a strategy
   that could change them would not be comparable with its alternatives. The
   strategy is handed that structure and returns coordinates.

   WHAT DID NOT COME WITH IT. `Placed.parts` and `Group.start`/`.span` were
   both carried by the old version and read by nothing: `parts` because the
   `xN` suffix is measured by the right-hand card reserve and never drawn,
   and `start`/`span` because the tour replaced the staggered bloom (all
   groups opening together) with one namespace at a time, and the stagger
   they described stopped being computed. Dropped rather than moved —
   `timing` was only ever passed in to compute them.
   ═══════════════════════════════════════════════════════════════════════ */

/** The graph a field is built from. Structurally what `clusterSnapshot`
 *  exports, so the real snapshot satisfies it without adaptation. */
export interface FieldGraph {
  nodes: Record<string, GraphNode>;
  edges: readonly GraphEdge[];
}

/** One placed node. */
export interface FieldNode {
  id: string;
  /** Index into `Field.groups`. */
  gi: number;
  /** Index into its group's `subs` — the third level of the hierarchy. */
  sg: number;
  c: RGB;
  label: string;
  kind: GraphNode["kind"];
  x: number;
  y: number;
  z: number;
  r: number;
}

/** One group, with its own sub-buckets. */
export interface FieldGroup {
  name: string;
  n: number;
  cx: number;
  cy: number;
  cz: number;
  c: RGB;
  /** Packages within this group. A group with no internal structure gets a
   *  single implicit bucket, so the rendering path is the same either way. */
  subs: { key: string; n: number }[];
}

export interface Field {
  placed: FieldNode[];
  groups: FieldGroup[];
  /** Index pairs into `placed`, parallel to `edgeMeta`. */
  edges: Array<[number, number]>;
  /** The original edges. The draw needs these to decide whether docking has
   *  folded one away, and index pairs have lost that. */
  edgeMeta: GraphEdge[];
  /** Aggregated group-to-group edges, `[gi, gj, weight]`. */
  gedges: Array<[number, number, number]>;
  index: Map<string, number>;
  /** Nodes the strategy placed nowhere, parked on their group centre. Zero
   *  for every strategy in the registry; returned rather than warned about
   *  here so the caller decides whether a pile of nodes at one point is
   *  worth a console line on its surface. */
  missing: number;
}

/** The single implicit bucket, for a graph with no internal structure. */
export const ONE_BUCKET = "all";

export interface FieldOptions {
  /** Which sub-bucket a node belongs to. Defaults to one bucket for
   *  everything, which is what a graph with no monorepo layout wants. */
  bucketOf?: (n: GraphNode) => string;
  /** Buckets this should sort LAST, whatever their size — the supporting
   *  cast, which should not open the reading order. */
  lastBuckets?: readonly string[];
}

/** Build the field: group, bucket, place, and index.
 *
 *  Pure, and a function of (graph, strategy, bucketing) only. No scroll, no
 *  camera, no stops, and no module-level data. */
export function buildField(
  g: FieldGraph,
  strategy: LayoutStrategy,
  opts: FieldOptions = {}
): Field {
  const bucketOf = opts.bucketOf ?? (() => ONE_BUCKET);
  const last = new Set(opts.lastBuckets ?? []);

  const all = Object.values(g.nodes);
  const counts = new Map<string, number>();
  for (const n of all) counts.set(n.group, (counts.get(n.group) ?? 0) + 1);
  // Biggest group first. The reading order of the field follows this, so it
  // has to come from the data and not from object key order.
  const names = [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)!);

  const request: LayoutGroup[] = names.map(name => {
    const members = all.filter(n => n.group === name);
    const byKey = new Map<string, GraphNode[]>();
    for (const n of members) {
      const k = bucketOf(n);
      const arr = byKey.get(k);
      if (arr) arr.push(n);
      else byKey.set(k, [n]);
    }
    // Named buckets first and biggest first; the "last" ones always last.
    const keys = [...byKey.keys()].sort(
      (a, b) =>
        (last.has(a) ? 1 : 0) - (last.has(b) ? 1 : 0) ||
        byKey.get(b)!.length - byKey.get(a)!.length ||
        a.localeCompare(b)
    );
    return {
      name,
      members,
      buckets: keys.map(k => ({ key: k, members: byKey.get(k)! })),
    };
  });

  const placement = strategy.place({ groups: request });
  let missing = 0;

  const groups: FieldGroup[] = request.map((grp, i) => {
    const c = placement.groups[i] ?? { cx: 0, cy: 0, cz: 0 };
    return {
      name: grp.name,
      n: grp.members.length,
      cx: c.cx,
      cy: c.cy,
      cz: c.cz,
      c: HUE(grp.members[0]?.kind ?? "App"),
      subs: grp.buckets.map(b => ({ key: b.key, n: b.members.length })),
    };
  });

  const placed: FieldNode[] = [];
  request.forEach((grp, gIdx) => {
    const centre = placement.groups[gIdx] ?? { cx: 0, cy: 0, cz: 0 };
    grp.buckets.forEach((b, bi) => {
      for (const n of b.members) {
        // A strategy that forgets a node is a bug in the strategy, but
        // dropping it here would desync every index built below. Park it on
        // its group centre and count it, so the failure is visible as a pile
        // rather than as a node that quietly ceased to exist.
        const pos = placement.nodes.get(n.id);
        if (!pos) missing++;
        placed.push({
          id: n.id,
          gi: gIdx,
          sg: bi,
          c: HUE(n.kind),
          label: n.name,
          kind: n.kind,
          x: pos?.x ?? centre.cx,
          y: pos?.y ?? centre.cy,
          z: pos?.z ?? centre.cz,
          r: RADIUS(n.kind),
        });
      }
    });
  });

  const index = new Map(placed.map((p, i) => [p.id, i]));
  const edges: Array<[number, number]> = [];
  const edgeMeta: GraphEdge[] = [];
  for (const e of g.edges) {
    const a = index.get(e.src),
      b = index.get(e.dst);
    if (a !== undefined && b !== undefined) {
      edges.push([a, b]);
      edgeMeta.push(e);
    }
  }

  // Aggregated group-to-group edges, drawn only while both ends are closed.
  //
  // From ALL edges, including the ones docking folds away at node level.
  // Filtering these by the fold was wrong and it cost the overview its
  // point: `gitops` connects to almost every namespace in the cluster, and
  // with the repos folded that fact disappeared entirely — the establishing
  // shot became a scatter of unrelated dots.
  //
  // Folding and aggregating answer different questions. A hub drawn at NODE
  // level is one line per dependent, which is a fan across the frame saying
  // "deployed by flux" fifty times. The same hub drawn at GROUP level is one
  // line per namespace pair, which is the shape of the system. The first is
  // noise and folds; the second is the thing the overview exists to show.
  const gset = new Map<string, [number, number, number]>();
  for (let ei = 0; ei < edges.length; ei++) {
    const [i, j] = edges[ei];
    const a = placed[i].gi,
      b = placed[j].gi;
    if (a === b) continue;
    const k = a < b ? `${a}:${b}` : `${b}:${a}`;
    const cur = gset.get(k);
    if (cur) cur[2]++;
    else gset.set(k, [Math.min(a, b), Math.max(a, b), 1]);
  }

  return { placed, groups, edges, edgeMeta, gedges: [...gset.values()], index, missing };
}
