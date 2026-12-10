/* ═══════════════════════════════════════════════════════════════════════════
   THE CAMERA — one projection, looked through by more than one page
   ═══════════════════════════════════════════════════════════════════════════

   Canvas 2D with real 3D maths. This file holds the whole of it: a yaw/pitch
   rotation of the world, a depth foreshortening, and the screen mapping.
   Lifted verbatim out of `PlanView`'s frame loop so the trivial cases on
   /demo can be drawn through the same lens as the tour.

   TWO projections, and the distinction is load-bearing. `unit` is the space
   the FIT is measured in — before zoom and offset, which are what the fit is
   about to decide. `screen` is the same point once it has. Deriving the fit
   from a world-space radius instead was how the first version of the tour
   ended up filling 25% of a 2.5:1 frame: the camera rotates x into depth and
   the pitch compresses y, so world extent does not predict screen extent.
   Project once at unit scale, measure, then scale to fill.

   `screen` is exactly `unit` scaled by `zoom` and offset by `(ox, oy)` about
   the frame centre, so a caller that measures with one and draws with the
   other cannot disagree with itself.
   ═══════════════════════════════════════════════════════════════════════ */

export interface CameraParams {
  /** Rotation about the vertical axis, radians. */
  yaw: number;
  /** Look-down, radians. Negative looks down onto the ground plane. */
  pitch: number;
  /** Screen px per unit-space px. Decided by the fit. */
  zoom: number;
  /** Pan, in screen px, applied after the frame centre. */
  ox: number;
  oy: number;
  /** Frame size, in CSS px. */
  W: number;
  H: number;
}

export interface Projector {
  /** The fit's own space: rotated and foreshortened, before zoom and pan. */
  unit(x: number, y: number, z: number): { x: number; y: number };
  /** Screen space. `k` is the foreshortening (glyph scale, depth cull) and
   *  `z` is camera-space depth, for painter ordering. */
  screen(
    x: number,
    y: number,
    z: number
  ): {
    sx: number;
    sy: number;
    k: number;
    z: number;
  };
}

/** Build both projections for one set of camera parameters.
 *
 *  The trig runs once here rather than once per node, which is why this is a
 *  factory and not a pair of free functions taking angles. */
export function projector(c: CameraParams): Projector {
  const cy = Math.cos(c.yaw),
    sy = Math.sin(c.yaw);
  const cp = Math.cos(c.pitch),
    sp = Math.sin(c.pitch);
  const rot = (x: number, y: number, z: number) => {
    const x1 = x * cy - z * sy;
    const z1 = x * sy + z * cy;
    return { x: x1, y: y * cp - z1 * sp, z: y * sp + z1 * cp };
  };
  return {
    unit(x, y, z) {
      const r = rot(x, y, z);
      const k = 900 / (900 + r.z * 0.9 + 520);
      return { x: r.x * k, y: r.y * k };
    },
    screen(x, y, z) {
      const r = rot(x, y, z);
      const k = (900 / (900 + r.z * 0.9 + 520)) * c.zoom;
      return {
        sx: c.W / 2 + c.ox + r.x * k,
        sy: c.H / 2 + c.oy + r.y * k,
        k,
        z: r.z,
      };
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE FIT — where the camera stands, for anyone who has to decide it
   ═══════════════════════════════════════════════════════════════════════════

   This was welded inside `PlanView`'s frame loop, tangled with the stop
   card's measured box, the per-stop interpolation and the exit. That was
   survivable while `PlanView` was the only thing that drew. It stopped being
   survivable the moment a second surface needed a camera: a configurator that
   writes its own fit is a SECOND expression of "where does the camera stand",
   which is the bug `world()`'s comment in `PlanView` is a standing receipt
   for — two expressions of one position, drifting apart until nodes end up
   outside a frame no amount of padding tuning can fix.

   So the arithmetic is here and the TOUR'S CHOICES stay with the tour. The
   split is deliberate and it is the whole design:

     here      the bounding box, the padded box, the whole-field fit, the
               focused zoom and its cap, the anchor clamp, and the offset
               that puts an aim point under an anchor.
     the tour  which nodes are hidden, how wide the pads are (it measures a
               card), which group is being framed, how far the focus has
               committed, the pull-back arc, and the exit.

   Nothing here knows what a stop is, and nothing here reads a clock. Hand it
   a box, a frame and a focus and it answers with a zoom and a pan.
   ═══════════════════════════════════════════════════════════════════════ */

/** The extent of a point set in unit space.
 *
 *  The real BOUNDING BOX, not a max radius from the origin. The first version
 *  took max|x| and max|y| and centred on the origin, which is correct only
 *  for a field symmetric about it — after yaw and pitch it is not, so the
 *  graph sat up and to the left with dead space opposite. `midX`/`midY` are
 *  the box midpoint for exactly that reason. */
export interface FieldBounds {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  /** Extent, floored at 1 so a degenerate field cannot divide by zero. */
  w: number;
  h: number;
  midX: number;
  midY: number;
}

/** Bounding box of `pts`, or null when `include` admits nothing.
 *
 *  `include` is an index predicate rather than a filtered array because the
 *  caller already holds positions for EVERY node — the camera may aim at one
 *  that is not drawn — and only the drawn ones may widen the box. Framing the
 *  picture around nodes nobody can see is how the visible field ended up
 *  using two thirds of the frame with the rest empty. */
export function boundsOf(
  pts: readonly { x: number; y: number }[],
  include?: (i: number) => boolean
): FieldBounds | null {
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    if (include && !include(i)) continue;
    const u = pts[i];
    if (u.x < x0) x0 = u.x;
    if (u.x > x1) x1 = u.x;
    if (u.y < y0) y0 = u.y;
    if (u.y > y1) y1 = u.y;
  }
  // Infinity survives when nothing was admitted — and also when every
  // admitted point carried a NaN, which is the same answer: this set cannot
  // be framed, ask the caller for another one.
  if (!Number.isFinite(x0)) return null;
  return {
    x0,
    x1,
    y0,
    y1,
    w: Math.max(1, x1 - x0),
    h: Math.max(1, y1 - y0),
    midX: (x0 + x1) / 2,
    midY: (y0 + y1) / 2,
  };
}

/** Where a subset of the field sits and how big it is: the CENTROID, with the
 *  subset's own extent. Distinct from `FieldBounds` on purpose — the camera
 *  aims at the middle of the things it is framing, not at the middle of their
 *  bounding box, so one outlier does not drag the aim off the cluster. */
export interface FieldSpan {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Centroid and extent of the points `at(i)` answers for, skipping nulls.
 *
 *  Null means "on a card, not on the map" — a node folded all the way into a
 *  chip draws nothing, so including it would frame a group around a centroid
 *  with nothing at it. That is how a namespace whose members mostly fold
 *  ended up with its one surviving node off to the side of the frame.
 *
 *  Indices plus a lookup rather than an array of points: this runs per frame
 *  and the caller already holds the positions, so there is nothing to gain
 *  from allocating a copy of them sixty times a second. Returns null when
 *  every member is folded; the caller decides what to frame instead, because
 *  only the caller knows what else there is. */
export function spanOf(
  idx: Iterable<number>,
  at: (i: number) => { x: number; y: number } | null
): FieldSpan | null {
  let ax = 0,
    ay = 0,
    n = 0;
  let a0 = Infinity,
    a1 = -Infinity,
    b0 = Infinity,
    b1 = -Infinity;
  for (const i of idx) {
    const u = at(i);
    if (!u) continue;
    ax += u.x;
    ay += u.y;
    n++;
    if (u.x < a0) a0 = u.x;
    if (u.x > a1) a1 = u.x;
    if (u.y < b0) b0 = u.y;
    if (u.y > b1) b1 = u.y;
  }
  if (!n) return null;
  return { x: ax / n, y: ay / n, w: Math.max(1, a1 - a0), h: Math.max(1, b1 - b0) };
}

/** Screen-space margins the fit must keep clear, in CSS px.
 *
 *  The caller decides these, and it has to: a pad reserve is a statement
 *  about what else is ON the frame — a measured card, a group label that
 *  hangs outside the node box, a sticky heading. None of that is knowable
 *  here, and guessing it is how the open namespace ended up framed THROUGH
 *  an opaque panel. */
export interface FitPads {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The smallest share of an axis the picture is allowed to be squeezed to.
 *
 *  Two fifths, and not the flat 120px this used to floor at. 120px of picture
 *  inside a 390px frame is the same defect merely centred: below about this
 *  share the reserves have stopped being margins AROUND a picture and have
 *  become the picture. */
const MIN_BOX_FRAC = 0.4;

/** Absolute floor, for a frame too small for the fraction to mean anything. */
const MIN_BOX_PX = 120;

/** How much of a pad pair a frame can actually give, with their ratio kept.
 *
 *  A PAD IS A REQUEST, NOT A FACT, and that is the whole of this function.
 *  `availW = Math.max(120, W - left - right)` honoured the floor while
 *  leaving `pads` describing a box that was no longer inside the frame: on a
 *  390px portrait frame the node-card and group-label reserves came to 358px,
 *  so the padded box was floored to 120 while its left edge still sat at 358.
 *  The anchor clamp's lower bound (`left + halfSeen`) therefore landed ABOVE
 *  its upper bound (`W - right - halfSeen`), the outer `Math.min` took the
 *  upper one, and the entire field was slammed to x≈40 — a half-off-screen
 *  blob with three fifths of the viewport empty and no scroll to reach the
 *  rest of it. Measured ink per horizontal fifth: [8523, 3379, 0, 0, 0].
 *
 *  An unsatisfiable pair is scaled back proportionally instead, each side
 *  keeping its share of what there is. That restores the invariant the clamp
 *  depends on — `lead + box + trail === extent`, so lower <= upper for any
 *  `halfSeen <= box / 2` — rather than guarding the symptom at the clamp.
 *
 *  Nothing happens in landscape: at 1600x900 the same pads ask for 358 of
 *  1600 and get all of it, so the arithmetic below is the old expression. */
function honour(lead: number, trail: number, extent: number) {
  const floor = Math.min(extent, Math.max(MIN_BOX_PX, extent * MIN_BOX_FRAC));
  const room = extent - floor;
  // A frame smaller than its own floor has nothing to reserve with.
  if (room <= 0) return { lead: 0, trail: 0, box: extent };
  const want = lead + trail;
  if (want <= room) return { lead, trail, box: extent - want };
  // `want > room >= 0` here, so it is safe to divide by.
  const k = room / want;
  return { lead: lead * k, trail: trail * k, box: floor };
}

export interface FitRequest {
  /** The whole field. What gets framed when `focus` is 0. */
  field: FieldBounds;
  /** What the camera is committing to. Already interpolated by the caller —
   *  the tour glides this between two stops, and a static surface just hands
   *  over the thing it is looking at. */
  frame: FieldSpan;
  /** How far the camera has committed to `frame`, 0..1. At 0 the zoom is the
   *  whole-field fit exactly and the camera is centred. */
  focus: number;
  pads: FitPads;
  /** Frame size, CSS px. */
  W: number;
  H: number;
  /** Where the subject sits in the padded box, 0..1 per axis. Off centre
   *  gives a card a side to live on. Blended in by `focus`, so an unfocused
   *  camera is always centred. */
  anchor: readonly [number, number];
  /** Multiplier on the focused zoom. >1 pushes in further. */
  zoomK: number;
  /** Cap on the focused zoom, as a multiple of the whole-field fit, so a
   *  single-node frame does not magnify to absurdity. */
  focusZoom: number;
  /** A uniform extra scale, applied to the fitted zoom BEFORE the pan is
   *  derived from it — which is where the tour's exit scale goes, and why it
   *  is a parameter rather than something the caller multiplies afterwards:
   *  `ox`/`oy` are computed FROM the zoom, so scaling after the fact would
   *  leave the pan describing a different zoom than the one being drawn.
   *  Defaults to 1. */
  zoomMul?: number;
  /** Extra upward pan in screen px, subtracted from `oy` — the tour's exit
   *  rise. Defaults to 0. */
  panY?: number;
}

export interface Fit {
  /** Screen px per unit-space px. Feed straight to `projector`. */
  zoom: number;
  /** Pan, screen px, about the frame centre. Feed straight to `projector`. */
  ox: number;
  oy: number;
  /** The whole-field fit, before any focus. Exposed because it is the
   *  reference `focusZoom` is a multiple OF, so a caller reporting "how far
   *  in are we" has the denominator. */
  fitZoom: number;
  /** The padded box the fit was measured against. */
  availW: number;
  availH: number;
  /** The pads the frame could actually GIVE — the requested ones, or their
   *  proportional share when they did not fit (see `honour`). Exposed because
   *  `left + availW + right === W` is the invariant that keeps the anchor
   *  clamp well-ordered, and an invariant nothing can read is an invariant
   *  nothing can check. */
  pads: FitPads;
  /** Unit-space extent actually on screen — what a glyph scale tracks. */
  seen: number;
  /** Resolved screen position of the anchor, after the clamp. */
  anchorX: number;
  anchorY: number;
  /** The unit-space point sitting under the anchor. */
  aimX: number;
  aimY: number;
}

/** Decide the camera: one zoom and one pan, from a box, a frame and a focus.
 *
 *  THE FIT IS MEASURED IN UNIT SPACE, never from a world-space radius. The
 *  camera rotates x into depth and the pitch compresses y, so world extent
 *  does not predict screen extent — tuning constants against one viewport is
 *  how the first version of this filled 25% of a 2.5:1 frame. Project once
 *  through `Projector.unit`, measure, then scale to fill. See this file's
 *  header for why `unit` and `screen` cannot then disagree about the result. */
export function fitField(r: FitRequest): Fit {
  const { field: b, frame: f, focus, pads, W, H } = r;
  // The pads the frame can GIVE, which is not always the pads asked for —
  // see `honour`. Everything below reads these and never `r.pads`, so the
  // padded box the fit measures is always a real sub-rectangle of the frame.
  const hz = honour(pads.left, pads.right, W);
  const vt = honour(pads.top, pads.bottom, H);
  const availW = hz.box;
  const availH = vt.box;
  const fitZoom = Math.min(availW / b.w, availH / b.h);

  // The focused zoom comes from the FRAME'S OWN extent rather than a fixed
  // multiplier, so a two-node subject and an eleven-node one both end up
  // filling the frame. Two fractions rather than one because the fences and
  // the cards extend past the node box further horizontally than vertically.
  const groupZoom = Math.min((availW * 0.74) / f.w, (availH * 0.68) / f.h) * r.zoomK;
  const targetZoom = Math.min(groupZoom, fitZoom * r.focusZoom * r.zoomK);
  const zoom = (fitZoom + (targetZoom - fitZoom) * focus) * (r.zoomMul ?? 1);

  const seen = b.w + (f.w - b.w) * focus;

  // CLAMPED INTO THE PADDED BOX. The anchor is a taste about where the
  // subject sits in frame, not a licence to put half of it back under
  // whatever the pads were reserved for: reserving `left` only moves the box,
  // and an anchor near its left edge still hangs a wide frame's left half
  // outside it.
  //
  // The two bounds cannot cross, and that is not luck: `honour` guarantees
  // `hz.lead + availW + hz.trail === W`, so the upper bound is exactly
  // `hz.lead + availW - halfSeen` and `halfSeen <= availW / 2` by the line
  // above. Crossed bounds are what made `Math.min` resolve to the LEFT of
  // the frame on a portrait viewport.
  const halfSeen = Math.min(availW, seen * zoom) / 2;
  const anchorX = Math.min(
    Math.max(hz.lead + availW * (0.5 + (r.anchor[0] - 0.5) * focus), hz.lead + halfSeen),
    W - hz.trail - halfSeen
  );
  const anchorY = vt.lead + availH * (0.5 + (r.anchor[1] - 0.5) * focus);
  const aimX = b.midX + (f.x - b.midX) * focus;
  const aimY = b.midY + (f.y - b.midY) * focus;
  const ox = anchorX - W / 2 - aimX * zoom;
  const oy = anchorY - H / 2 - aimY * zoom - (r.panY ?? 0);

  return {
    zoom,
    ox,
    oy,
    fitZoom,
    availW,
    availH,
    seen,
    pads: { left: hz.lead, right: hz.trail, top: vt.lead, bottom: vt.trail },
    anchorX,
    anchorY,
    aimX,
    aimY,
  };
}
