import type { GraphNode } from "./graphModel";

/* ═══════════════════════════════════════════════════════════════════════════
   LAYOUT STRATEGIES — where the nodes go, swappable
   ═══════════════════════════════════════════════════════════════════════════

   One strategy used to be hard-coded into the renderer. Comparing two meant
   editing trigonometry in the middle of a draw loop, so in practice nobody
   compared anything. A strategy is now a pure function from a bucketed graph
   to coordinates, and the tour names the one it wants.

   ── the part that is NOT a strategy ──────────────────────────────────────
   Grouping by namespace and bucketing by package are the same for every
   layout — they come from the data, not from a taste about arrangement. The
   renderer does that once and hands the result over. A strategy decides
   POSITIONS and nothing else, which is what keeps them comparable.

   ── projection ───────────────────────────────────────────────────────────
   A strategy must declare which projection it is built for, because getting
   this wrong looks like a rendering bug rather than a layout choice. The
   camera looks down at a tilted ground plane. `phyllotaxis` and
   `tiered-radial` spread across that floor and NEED the tilt to read as
   depth. `columns` and `layered-dag` are 2D arrangements whose meaning lives
   in x and y; tilted, their rows shear into diagonals and the structure they
   exist to show is destroyed. So they ask for `flat` and the camera all but
   removes the pitch.
   ═══════════════════════════════════════════════════════════════════════ */

/* Both tables below are PARTIAL with a fallback, deliberately, and this is
 * the second time the lesson has been paid for. They were total
 * `Record<GraphNode["kind"], …>` maps, which means every widening of the
 * kind union is a compile error in a rendering file — and worse, a kind that
 * slips in at RUNTIME from a regenerated fixture yields `undefined`, which
 * becomes `NaN` the moment it is multiplied, which puts the node at no
 * coordinate at all. A node that is silently nowhere is the hardest possible
 * failure to see. Unknown kinds now land in the middle tier and say so. */

const TIER_BY_KIND: Partial<Record<string, number>> = {
  // negative is up: the entry layer and its sources sit above the workloads
  Zone: -1.5,
  Repo: -1,
  Cloud: -1,
  App: 0,
  VM: 0,
  Group: 0,
  // positive is down: what the workloads sit on top of
  Database: 1,
  Volume: 2,
};

/** Altitude by kind, in world units, so the routing/service/datastore
 *  tiering reads as height in a plan view instead of competing with
 *  clustering for horizontal space. */
export const TIER = (kind: string): number => TIER_BY_KIND[kind] ?? 0;

const DEPTH_BY_KIND: Partial<Record<string, number>> = {
  // sources and entry points: nothing in the graph depends on these
  Zone: 0,
  Repo: 0,
  Cloud: 0,
  App: 1,
  VM: 1,
  Group: 1,
  Database: 2,
  Volume: 3,
};

/** Reading order for layered layouts: what depends on what. Also drives the
 *  radial rings, where deeper means closer to the core. */
const DEPTH = (kind: string): number => DEPTH_BY_KIND[kind] ?? 1;

/** The deepest value DEPTH can return, read off the table rather than
 *  written down twice. Radial rings are measured against THIS rather than
 *  against a namespace's own ring count, so a depth means one radius
 *  everywhere in the field; see `tiered-radial`. */
const MAX_DEPTH = Math.max(1, ...(Object.values(DEPTH_BY_KIND) as number[]));

export interface LayoutBucket {
  key: string;
  members: GraphNode[];
}

export interface LayoutGroup {
  name: string;
  members: GraphNode[];
  /** Packages within this namespace, from the repo's own structure. A
   *  namespace with no monorepo layout gets one implicit bucket, so every
   *  strategy sees the same shape either way. */
  buckets: LayoutBucket[];
}

export interface LayoutRequest {
  /** Biggest group first — strategies may rely on this ordering to put the
   *  densest material where there is room for it. */
  groups: LayoutGroup[];
}

export interface LayoutPlacement {
  /** Group centres, parallel to `request.groups`. */
  groups: { cx: number; cy: number; cz: number }[];
  /** Node positions by id. Every node in the request must appear. */
  nodes: Map<string, { x: number; y: number; z: number }>;
}

export interface LayoutStrategy {
  name: string;
  /** Shown in the dev picker. */
  label: string;
  /** One line on what this arrangement is for. */
  about: string;
  /** "ground" wants the camera's full tilt; "flat" wants almost none. */
  projection: "ground" | "flat";
  place(req: LayoutRequest): LayoutPlacement;
}

/** Field radius. Every strategy works inside roughly the same extent, so
 *  switching one for another does not also change the camera's framing — the
 *  comparison should be about arrangement, not about scale. */
const FIELD = 380;

/** Radius nothing is placed inside, as a fraction of FIELD.
 *
 *  `sqrt((i + 0.5) / n)` is the equal-AREA sunflower: every ring gets the
 *  same area, so world-space density is uniform from the centre to the rim.
 *  Uniform in world space is not uniform on screen. The camera is oblique and
 *  looks across the plane, so the middle of the disc is also where the
 *  projection converges — the centre receives its full share of groups AND
 *  the most foreshortening, and reads as a knot with open space around it.
 *
 *  An inner hole trades a little of the disc's area for room where the
 *  crowding actually is. The distribution stays equal-area across the
 *  remaining annulus, so the rim does not thin out to pay for it. */
const INNER = 0.3;

/** Radius for the i-th of n groups on the ground plane.
 *
 *  Shared by both ground strategies rather than written twice: they had
 *  identical copies of the sqrt expression, and a spread change that fixed
 *  one of them silently would be the kind of divergence this file has
 *  already been caught in once. */
function groundRadius(i: number, n: number): number {
  const even = Math.sqrt((i + 0.5) / Math.max(1, n));
  return FIELD * (INNER + (1 - INNER) * even);
}
/** The frame is about 2.5:1, so the floor is stretched in x and squashed in
 *  z to be shaped like the window it is seen through. */
const XK = 1.65,
  ZK = 0.78;

function emptyPlacement(): LayoutPlacement {
  return { groups: [], nodes: new Map() };
}

/* ─────────────────────────────────────────────────────────────────────────
   PHYLLOTAXIS — the original, and still the default.

   Golden-angle spiral rather than a grid or a ring: it fills a disc evenly
   at any group count, with no rows to moiré and no arc that reads as a
   deliberate circle. Groups sit on the ground plane and kind supplies
   altitude.

   This replaced a first version that placed groups on an ellipse in the
   VERTICAL plane. Under an oblique camera that projects to a diagonal
   streak, which is exactly what it looked like.
   ───────────────────────────────────────────────────────────────────────── */
const phyllotaxis: LayoutStrategy = {
  name: "phyllotaxis",
  label: "Phyllotaxis",
  about: "Golden-angle disc on the ground plane. Even at any count.",
  projection: "ground",
  place(req) {
    const out = emptyPlacement();
    const GOLDEN = Math.PI * (3 - Math.sqrt(5));
    const n = req.groups.length;

    req.groups.forEach((g, i) => {
      const a = i * GOLDEN;
      const rad = groundRadius(i, n);
      const cx = Math.cos(a) * rad * XK;
      const cz = Math.sin(a) * rad * ZK;
      const cy = g.members[0]?.kind === "Repo" ? -48 : g.members[0]?.kind === "Database" ? 38 : 0;
      out.groups.push({ cx, cy, cz });

      const keys = g.buckets.length;
      g.buckets.forEach((b, bi) => {
        // One bucket sits on the group centre; several fan around it, with
        // the radius growing with bucket count so fences do not overlap.
        const single = keys === 1;
        const ba = (bi / keys) * Math.PI * 2 + i * 0.7;
        const brad = single ? 0 : 46 + keys * 9;
        const bcx = cx + Math.cos(ba) * brad * 1.5;
        const bcz = cz + Math.sin(ba) * brad;

        b.members.forEach((m, j) => {
          const ang = (j / Math.max(1, b.members.length)) * Math.PI * 2 + bi;
          const spread = 18 + Math.min(b.members.length, 10) * 3.6;
          out.nodes.set(m.id, {
            x: bcx + Math.cos(ang) * spread * 1.5,
            y: cy + TIER(m.kind) * 42,
            z: bcz + Math.sin(ang) * spread,
          });
        });
      });
    });
    return out;
  },
};

/* ─────────────────────────────────────────────────────────────────────────
   TIERED RADIAL — concentric rings by tier, inside each group.

   The entry layer is the hardest thing to find in the default field, because
   an ingress looks like every other dot. Here tier decides RADIUS rather
   than altitude: routing on the outside, apps in the band, storage at the
   core. A namespace reads as a target with a front door.

   Deliberately per-group rather than per-field. Putting every ingress in the
   cluster on one global ring would be a striking picture and would destroy
   namespace clustering — which the tour depends on, because the camera flies
   to namespaces.

   ── radius comes from the DEPTH, not from the ring index ────────────────
   Per-group placement is not permission to make radius mean something
   different in each group, and for a while it did. Radius was
   `(ringIndex / ringCount) * 54 + …`, so the outermost ring of a namespace
   sat at ~54 whatever was on it: the `ingress` namespace, which is nothing
   but Zones, put its Zones at r=18 as its only ring, while a namespace of
   one app and one volume pushed the APP out to r=70. An ingress was
   therefore no easier to find than before — the thing this strategy exists
   to fix. Radius is now `MAX_DEPTH - depth`, which is the same number in
   every namespace.

   Crowding scales the WHOLE namespace rather than one ring, for the same
   reason: a per-ring widening term let a busy app ring grow straight past
   the routing ring outside it and invert the picture.
   ───────────────────────────────────────────────────────────────────────── */
/** Radius of the core ring, and how much one tier of depth is worth on top
 *  of it. One tier has to be worth more than crowding can ever add, which is
 *  why crowding scales the namespace instead of a ring. */
const RING_IN = 16,
  RING_GAP = 20;
/** Arc length a member wants to itself on its ring. Drives the crowding
 *  scale: a ring is too tight when `members * RING_ARC` exceeds its
 *  circumference. */
const RING_ARC = 7;

const tieredRadial: LayoutStrategy = {
  name: "tiered-radial",
  label: "Tiered radial",
  about: "Rings by tier inside each namespace: routing out, storage in.",
  projection: "ground",
  place(req) {
    const out = emptyPlacement();
    const GOLDEN = Math.PI * (3 - Math.sqrt(5));
    const n = req.groups.length;

    req.groups.forEach((g, i) => {
      const a = i * GOLDEN;
      const rad = groundRadius(i, n);
      const cx = Math.cos(a) * rad * XK;
      const cz = Math.sin(a) * rad * ZK;
      out.groups.push({ cx, cy: 0, cz });

      // Ring by depth, innermost = most depended upon. Members of one ring
      // spread evenly around it, offset per ring so adjacent rings do not
      // line up into spokes.
      const rings = new Map<number, GraphNode[]>();
      for (const m of g.members) {
        const d = DEPTH(m.kind);
        const r = rings.get(d);
        if (r) r.push(m);
        else rings.set(d, [m]);
      }
      const depths = [...rings.keys()].sort((p, q) => q - p); // deepest first

      // One ring per tier, at the SAME radius in every namespace. `ri` below
      // is still used — but only to rotate each ring, never to size it.
      const ringOf = (d: number) => RING_IN + (MAX_DEPTH - d) * RING_GAP;
      // A ring with more members than its circumference can seat scales the
      // whole namespace out, so the rings keep both their order and their
      // spacing no matter how lopsided the membership is.
      let crowd = 1;
      for (const [d, members] of rings) {
        crowd = Math.max(crowd, (members.length * RING_ARC) / (2 * Math.PI * ringOf(d)));
      }

      depths.forEach((d, ri) => {
        const members = rings.get(d)!;
        const ringR = ringOf(d) * crowd;
        members.forEach((m, j) => {
          const ang = (j / members.length) * Math.PI * 2 + ri * 0.6 + i * 0.4;
          out.nodes.set(m.id, {
            x: cx + Math.cos(ang) * ringR * 1.5,
            y: TIER(m.kind) * 16, // a hint of altitude, not the main signal
            z: cz + Math.sin(ang) * ringR,
          });
        });
      });
    });
    return out;
  },
};

/* ─────────────────────────────────────────────────────────────────────────
   COLUMNS — grouped boxes, cards stacked vertically.

   What system-graph itself does, and the most legible arrangement of the
   set: nothing overlaps, every label is readable, the eye can count. It is
   also the least cinematic, because a grid has no depth for a moving camera
   to reveal. Worth having precisely because it is the honest baseline — a
   prettier layout that communicates less than this one is decoration.
   ───────────────────────────────────────────────────────────────────────── */
const columns: LayoutStrategy = {
  name: "columns",
  label: "Columns",
  about: "Grouped boxes, cards stacked. Most legible, least cinematic.",
  projection: "flat",
  place(req) {
    const out = emptyPlacement();
    const COL_W = 210,
      ROW_H = 30,
      GUTTER = 70,
      TOP = -400;
    // Shaped like the FRAME, not like a square. "Roughly square" is what
    // this used to aim at, via round(sqrt(groups)) — and square is the wrong
    // target in a window twice as wide as it is tall. On the real snapshot
    // it chose four columns and produced a board 840 wide and 1240 deep: a
    // narrow strip filling about a third of the picture, clipped top and
    // bottom, with both outer thirds of the frame empty.
    //
    // XK/ZK is this file's existing statement of how wide the frame is;
    // reuse it rather than writing a second one that can drift from it.
    const AR = XK / ZK;
    const rows = req.groups.reduce((s, g) => s + Math.max(1, g.members.length), 0);
    const aspect = (c: number) =>
      ((c - 1) * (COL_W + GUTTER) + COL_W) /
      Math.max(1, (rows * ROW_H + req.groups.length * GUTTER) / c);
    // Ratios, so being 2x too wide costs the same as being 2x too tall.
    const miss = (c: number) => Math.abs(Math.log(aspect(c) / AR));
    let cols = 1;
    for (let c = 2; c <= req.groups.length; c++) if (miss(c) < miss(cols)) cols = c;

    // Column heights accumulate, so a tall group pushes the next one down
    // its column rather than overlapping it.
    const colY: number[] = new Array(cols).fill(0);

    req.groups.forEach(g => {
      // The SHORTEST column, not `i % cols`. Groups arrive biggest first, so
      // round-robin handed column 0 the biggest of every cycle: on the real
      // snapshot it ran to 1270 deep while the last column stopped at 690,
      // and the long one was what hung off the top of the frame.
      let c = 0;
      for (let k = 1; k < cols; k++) if (colY[k] < colY[c]) c = k;
      const x = (c - (cols - 1) / 2) * (COL_W + GUTTER);
      const yTop = colY[c];
      const n = Math.max(1, g.members.length);
      colY[c] = yTop + n * ROW_H + GUTTER;

      // The centre of the MEMBERS, which sit on rows 0..n-1 — not the centre
      // of the n-row box, which is half a row lower. The renderer collapses
      // a closed namespace onto this point and expands an open one about it,
      // so half a row of error shows up twice.
      out.groups.push({ cx: x, cy: TOP + yTop + ((n - 1) * ROW_H) / 2, cz: 0 });

      // Buckets stay contiguous, so a package reads as a block within the
      // namespace's column instead of being interleaved with its siblings.
      let row = 0;
      for (const b of g.buckets) {
        for (const m of b.members) {
          out.nodes.set(m.id, { x, y: TOP + yTop + row * ROW_H, z: 0 });
          row++;
        }
      }
    });
    return out;
  },
};

/* ─────────────────────────────────────────────────────────────────────────
   LAYERED DAG — left to right by dependency depth.

   Repos on the left, the apps they deploy in the middle, the datastores
   those own on the right. Strong for a tour specifically because travel
   direction acquires meaning: moving right is moving down the stack.

   Namespaces become horizontal bands rather than clusters, which is the
   trade — the pipeline becomes visible, and the relative size of each
   namespace stops being legible at a glance.

   ── a band's centre is its centre of MASS ───────────────────────────────
   It used to be a constant `LAYER_X` for every band, which quietly cost the
   strategy its whole point. The renderer collapses a closed namespace onto
   its group centre, and all but one namespace is closed for all but one
   stop — so the overview, and the final whole-cluster shot, were a vertical
   string of dots with no left-to-right anywhere in them. A centroid puts a
   namespace of repos at the left of the field and a namespace of volumes at
   the right whether it is open or shut.

   ── the residual, which is real ─────────────────────────────────────────
   The pipeline is four layers wide and the band stack is one band per
   namespace deep, so past roughly a dozen namespaces the board is taller
   than it is wide however the bands are packed, and the overview is a
   ribbon down a wide frame. Wrapping bands into a second column would fix
   the shape and break the meaning — further right would stop meaning
   further down the stack — so it is not done. This strategy earns its keep
   with a namespace OPEN; the overview is where it is weakest.
   ───────────────────────────────────────────────────────────────────────── */
const layeredDag: LayoutStrategy = {
  name: "layered-dag",
  label: "Layered DAG",
  about: "Left to right by dependency depth. Namespaces become bands.",
  projection: "flat",
  place(req) {
    const out = emptyPlacement();
    const LAYER_X = 300,
      ROW_H = 26,
      BAND_PAD = 44;

    let y = -400;
    req.groups.forEach(g => {
      // Rows are per-layer, so a band is as tall as its fullest layer rather
      // than as tall as its total member count.
      const byDepth = new Map<number, GraphNode[]>();
      for (const m of g.members) {
        const d = DEPTH(m.kind);
        const arr = byDepth.get(d);
        if (arr) arr.push(m);
        else byDepth.set(d, [m]);
      }
      const tallest = Math.max(1, ...[...byDepth.values()].map(v => v.length));
      const bandH = tallest * ROW_H;

      let sx = 0,
        sy = 0,
        n = 0;
      for (const [d, members] of byDepth) {
        // Centre each layer's column within the band, so a short layer sits
        // beside the middle of a long one instead of at its top.
        const offset = (tallest - members.length) / 2;
        members.forEach((m, j) => {
          const p = { x: d * LAYER_X, y: y + (offset + j) * ROW_H, z: 0 };
          out.nodes.set(m.id, p);
          sx += p.x;
          sy += p.y;
          n++;
        });
      }
      // Centre of mass, so a band of repos sits left and a band of volumes
      // sits right even while they are collapsed to a single dot each. An
      // empty namespace has no mass and falls back to the middle layer.
      out.groups.push(
        n ? { cx: sx / n, cy: sy / n, cz: 0 } : { cx: LAYER_X, cy: y + bandH / 2, cz: 0 }
      );
      y += bandH + BAND_PAD;
    });
    return out;
  },
};

export const LAYOUTS: Record<string, LayoutStrategy> = {
  [phyllotaxis.name]: phyllotaxis,
  [tieredRadial.name]: tieredRadial,
  [columns.name]: columns,
  [layeredDag.name]: layeredDag,
};

export const DEFAULT_LAYOUT = phyllotaxis.name;

/** Resolve a layout by name, falling back LOUDLY.
 *
 *  Loudly because a typo in the tour would otherwise present as the layout
 *  silently not taking effect, which is far harder to notice than a warning
 *  naming the options. */
export function pickLayout(name: string | undefined | null): LayoutStrategy {
  if (!name) return LAYOUTS[DEFAULT_LAYOUT];
  const found = LAYOUTS[name];
  if (found) return found;
  console.warn(
    `[layouts] unknown layout "${name}" — falling back to ` +
      `"${DEFAULT_LAYOUT}". Known: ${Object.keys(LAYOUTS).join(", ")}.`
  );
  return LAYOUTS[DEFAULT_LAYOUT];
}
