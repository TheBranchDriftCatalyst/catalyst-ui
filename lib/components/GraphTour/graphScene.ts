/* Shared drawing core. Callers supply projected geometry, camera state and fold progress. */

/* ── palette ─────────────────────────────────────────────────────────────
 * Drawing vocabulary, so every surface that draws this graph colours a
 * Database the same. */

export type RGB = readonly [number, number, number];
export const AMBER: RGB = [255, 182, 39];
export const CYAN: RGB = [77, 219, 208];
export const VIOLET: RGB = [145, 94, 255];
export const STEEL: RGB = [143, 180, 201];

// Unknown snapshot kinds use the default below.
const HUE_BY_KIND: Partial<Record<string, RGB>> = {
  Zone: STEEL,
  Repo: VIOLET,
  Cloud: STEEL,
  App: AMBER,
  VM: AMBER,
  Group: AMBER,
  Database: CYAN,
  Volume: CYAN,
};
export const HUE = (kind: string): RGB => HUE_BY_KIND[kind] ?? STEEL;

/** Dot radius by kind. Repos and routing read as larger because there are
 *  few of them and they anchor the reading order. */
const RADIUS_BY_KIND: Partial<Record<string, number>> = {
  Repo: 8.2,
  Zone: 7.3,
  Database: 7.0,
  Volume: 5.9,
};
export const RADIUS = (kind: string): number => RADIUS_BY_KIND[kind] ?? 5.1;

// Shared by the card renderer and width measurement.
export const CARD_FS = 19;

/** A satellite folded onto an owner's card. */
export interface Chip {
  sat: string;
  label: string;
  c: RGB;
}

/** Longest label drawn in full. Above it `middleEllipsis` takes the middle
 *  out; the result is always exactly this many characters. */
export const CARD_LABEL_MAX = 17;
/** Longest chip label drawn in full. Chips are drawn at 0.78 of the card
 *  size, so they get a shorter budget than a card does. */
export const CHIP_LABEL_MAX = 10;

// Keep the namespace prefix and the suffix that distinguishes sibling nodes.
export function middleEllipsis(name: string, max: number): string {
  if (name.length <= max) return name;
  const keep = max - 1; // the ellipsis costs one
  const tail = Math.ceil(keep / 2);
  return name.slice(0, keep - tail) + "…" + name.slice(name.length - tail);
}

/** The card label as the card draws it. Exported because the right-hand
 *  reserve has to measure the same string the draw writes. */
export const cardLabel = (name: string) => middleEllipsis(name, CARD_LABEL_MAX);

/** Widest card the frame has to accommodate, in CSS px, measured with the
 *  real font at the largest scale a card is drawn at.
 *
 *  Uncached on purpose: the label set belongs to the caller, and a cache
 *  here would hand one page's widest label to another. Callers with a fixed
 *  set memoise it themselves. */
export function cardReserveFor(ctx: CanvasRenderingContext2D, labels: Iterable<string>): number {
  const sc = 1.2,
    fs = CARD_FS * sc;
  const prev = ctx.font;
  ctx.font = `500 ${fs.toFixed(1)}px ui-monospace, "JetBrains Mono", monospace`;
  let w = 0;
  for (const label of labels) w = Math.max(w, ctx.measureText(label).width);
  ctx.font = prev;
  // text + the card's own padding (6*sc each side + a 7*sc rule) + the 7*sc
  // gap between the node and the card.
  return w + 6 * sc * 2 + 7 * sc + 7 * sc;
}

/** A hoverable thing. Nodes are points, edges are segments, and both carry
 *  a stable id so a description written against the graph can be attached to
 *  either without the renderer knowing what a description is.
 *
 *  An edge id is `edge:<src>|<dst>|<kind>` — derived from the graph rather
 *  than from an array index, so it survives a re-layout, a re-ingest and a
 *  change of layout strategy. An index would not. */
export type HitTarget =
  | { t: "node"; id: string; sx: number; sy: number }
  | { t: "edge"; id: string; ax: number; ay: number; bx: number; by: number };

export const edgeHitId = (e: { src: string; dst: string; kind: string }) =>
  `edge:${e.src}|${e.dst}|${e.kind}`;

/** Put the hover card beside a point without letting it leave the frame.
 *  Shared by the node and edge cards: two copies of this is how the edge
 *  card ended up with no placement at all. */
export function placeTip(el: HTMLElement, x: number, y: number, W: number, H: number) {
  // Flip before the card would leave the viewport rather than after.
  const w = el.offsetWidth || 280,
    h = el.offsetHeight || 120;
  const left = x + 18 + w > W ? x - 18 - w : x + 18;
  const top = Math.min(Math.max(10, y - h / 2), H - h - 10);
  el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
}

/* ── the scene ───────────────────────────────────────────────────────────── */

/** One node, projected, with its fold already resolved. */
export interface SceneNode {
  id: string;
  /** Screen position, CSS px. */
  sx: number;
  sy: number;
  /** Foreshortening at this depth — the card cull's axis. */
  k: number;
  /** Camera-space depth, for painter ordering. */
  z: number;
  c: RGB;
  /** Dot radius before the glyph scale. */
  r: number;
  /** How present this node is, 0..1. ONE channel for group expansion and
   *  folding together, so a folded node leaves alpha, hit-testing and the
   *  edge-resolution branches at once and nothing has to learn about docking
   *  separately. */
  m: number;
  label: string;
  /** Index into `Scene.groups`, or -1 for a node in no group. */
  gi: number;
  /** Index into its group's `subs` — the third level of the hierarchy. */
  sg: number;
  /** How folded this node is (0 loose, 1 fully a chip) and the id of the
   *  card it flies into. `to` null means it is a chip on every owner at
   *  once, so it has nowhere singular to fly and fades in place. */
  dock: { t: number; to: string | null };
}

/** A group, drawn as one proxy dot while it is closed. */
export interface SceneGroup {
  name: string;
  /** Members, for the label and the proxy's size. */
  n: number;
  c: RGB;
  /** Projected proxy position. */
  sx: number;
  sy: number;
  /** Expansion, 0 closed to 1 open. */
  t: number;
  /** Packages within this group, for the inner fences. `muted` draws one as
   *  scenery — steel, dimmer, no count. */
  subs: { key: string; n: number; muted: boolean }[];
}

/** A node-level edge. Indices into `Scene.nodes`. */
export interface SceneEdge {
  a: number;
  b: number;
  /** `edgeHitId` of the edge this came from. */
  id: string;
  /** How much of it survives docking. 1 draws it, 0 folds it away. */
  fold: number;
}

/** Everything one frame draws. */
export interface Scene {
  nodes: SceneNode[];
  groups: SceneGroup[];
  /** Aggregated group-to-group edges, `[gi, gj, weight]`, drawn only while
   *  both ends are closed. */
  groupEdges: readonly (readonly [number, number, number])[];
  edges: SceneEdge[];
  /** The group whose fence and frame ports are drawn, or -1 for none. */
  active: number;
  /** Whether the active group wears a fence at all. */
  fenced: boolean;
  /** 0..1 of how far the ACTIVE group has unfolded. Fades the fence and the
   *  port badges in, which are the active group's own furniture.
   *
   *  Called `travel` until it was de-phased from the camera: the caller was
   *  handing over progress through the MOVE, so the fence faded up around a
   *  namespace that was still a single dot a third of a field away. What the
   *  fence wants is how open the thing it encloses is. See
   *  `lib/tourClocks.ts`. */
  unfold: number;
  /** How far the camera has committed to one group, 0..1. Quietens the
   *  group-level web. */
  focus: number;
  /** How much of the way the node CARDS are in, 0..1. */
  cardT: number;
  /** Glyph scale — tracks the extent actually on screen. */
  gScale: number;
  /** Seconds, for the dot pulse; null holds every dot still (reduced
   *  motion, and any still picture that has to be comparable). */
  time: number | null;
  /** Satellites folded onto each owner's card, by owner id. */
  chips: Map<string, Chip[]>;
  /** Right-hand margin the widest card needs, from `cardReserveFor`. */
  cardReserve: number;
}

/** What the draw needs to know about the pointer. */
export interface SceneHover {
  id: string | null;
  /** The mounted card, positioned beside whatever is hovered. */
  tip: HTMLElement | null;
}

/** Draw one frame, and return the hit targets it just made hoverable.
 *
 *  The hit targets come from the SAME branches as the pixels — an edge is
 *  hoverable only on the frames it is actually drawn on — which is the only
 *  arrangement where the two cannot drift apart. */
export function drawScene(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  s: Scene,
  hover: SceneHover
): HitTarget[] {
  const { nodes: P, groups, edges, cardT, gScale, unfold, active } = s;
  const byId = new Map(P.map((p, i) => [p.id, i]));
  const membersOf: number[][] = groups.map(() => []);
  for (let i = 0; i < P.length; i++) {
    if (P[i].gi >= 0) membersOf[P[i].gi].push(i);
  }

  // Published for the pointer handler. Collapsed nodes stack on their
  // group centre, so only the ones that have actually bloomed are
  // targetable — otherwise a dozen invisible nodes share one pixel and
  // the card shows whichever won the sort.
  // Every node that is DRAWN is hoverable, including the ones with no
  // edges. Sixteen nodes in this snapshot have no surviving edge — nine
  // volumes upstream cannot attribute to an owner, and the security
  // tier, whose edges are withheld by policy. Those are exactly the
  // nodes a reader most needs to be able to interrogate, and the old
  // 0.25 threshold made some of them unhoverable as well as unexplained.
  //
  // Still gated on being visible: a node collapsed onto its group centre
  // shares a pixel with a dozen others, so hovering there would return
  // whichever won a sort rather than what the reader pointed at.
  const nodeHits: HitTarget[] = [];
  for (const q of P) {
    if (q.m > 0.12) nodeHits.push({ t: "node", id: q.id, sx: q.sx, sy: q.sy });
  }
  // `hits` is returned AFTER the edge pass below, so an edge is hoverable
  // only on the frames it is actually drawn on — the hit target and the
  // pixels come from the same branch and cannot drift apart.
  const edgeHits: HitTarget[] = [];

  // ── the open group's frame, computed ONCE ────────────────────────────
  // Both the edge pass and the fence drawing need this rectangle, and
  // two expressions for one rectangle is the bug this file has already
  // paid for twice (see `world` in PlanView). Computed here because the
  // edges are drawn first and now terminate ON it.
  let fenceRect: { x0: number; y0: number; x1: number; y1: number } | null = null;
  if (active >= 0 && groups[active] && groups[active].t > 0.05) {
    let fa0 = Infinity,
      fa1 = -Infinity,
      fb0 = Infinity,
      fb1 = -Infinity;
    for (const mi of membersOf[active]) {
      const q = P[mi];
      if (q.m <= 0.01) continue;
      if (q.sx < fa0) fa0 = q.sx;
      if (q.sx > fa1) fa1 = q.sx;
      if (q.sy < fb0) fb0 = q.sy;
      if (q.sy > fb1) fb1 = q.sy;
    }
    if (Number.isFinite(fa0)) {
      const padIn = 26;
      fenceRect = {
        x0: fa0 - padIn,
        y0: fb0 - padIn - 20,
        x1: fa1 + s.cardReserve + 16,
        y1: fb1 + padIn,
      };
    }
  }

  /** Where a line leaving the frame crosses it, aimed at `(tx, ty)`. */
  const framePort = (r: NonNullable<typeof fenceRect>, tx: number, ty: number) => {
    const cx = (r.x0 + r.x1) / 2,
      cy = (r.y0 + r.y1) / 2;
    const dx = tx - cx,
      dy = ty - cy;
    if (!dx && !dy) return { px: cx, py: cy };
    // Scale the ray until it meets whichever side it reaches first.
    const sx = dx ? ((dx > 0 ? r.x1 : r.x0) - cx) / dx : Infinity;
    const sy = dy ? ((dy > 0 ? r.y1 : r.y0) - cy) / dy : Infinity;
    const t = Math.min(Math.abs(sx), Math.abs(sy));
    return { px: cx + dx * t, py: cy + dy * t };
  };

  // One port per foreign group, so twelve edges to the same place land on
  // one point of the frame instead of twelve. This IS the coalescing: once
  // the camera is inside a namespace, what matters is WHICH neighbours it
  // reaches and how heavily, not which individual node out there each line
  // was going to — that node is off screen.
  const framePorts = new Map<number, { px: number; py: number; n: number }>();

  ctx.clearRect(0, 0, W, H);
  ctx.globalCompositeOperation = "lighter";
  ctx.lineWidth = 1;

  // ── edges, at three levels of resolution ────────────────────────────
  // THE BUG THIS FIXES: alpha was min(a.m, b.m) for node edges and
  // (1 - max) for group edges, where m is a node's group expansion. With
  // exactly one namespace open, every edge LEAVING it scored 0 on both
  // formulas and vanished — the connections to the rest of the cluster
  // disappeared at precisely the moment you zoomed in to study them.
  // The old all-at-once bloom hid this because every group expanded
  // together, so min(m) was 1 for everyone. The tour exposed it.
  //
  // Three cases now, and the mixed one is also the answer to "coalesce
  // the outside nodes up one level": a collapsed node already sits ON its
  // group centre, so the edge terminates at the group's proxy dot instead
  // of at a node that is not drawn. One line to the namespace, not twelve
  // to invisible members.
  // Quietened, not removed, once the camera commits to a namespace. The
  // per-pair alpha below already drops a pair when either end expands,
  // but every OTHER pair stays at full strength, and a web of unrelated
  // namespaces drawn over an open fence is the noise the fold was meant
  // to clear. At the overview this term is 1 and the web is the subject.
  const webK = 1 - s.focus * 0.78;
  for (const [a, b, w] of s.groupEdges) {
    const ga = groups[a],
      gb = groups[b];
    if (!ga || !gb) continue;
    const al = (1 - Math.max(ga.t, gb.t)) * Math.min(0.42, 0.1 + w * 0.045) * webK;
    if (al <= 0.006) continue;
    ctx.strokeStyle = `rgba(143,180,201,${al.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(ga.sx, ga.sy);
    ctx.lineTo(gb.sx, gb.sy);
    ctx.stroke();
  }
  // Mixed edges collapse onto (expanded node -> foreign group), so the
  // dozen members of a closed namespace do not stack a dozen identical
  // lines on the same two pixels and burn out under additive blending.
  const drawnMixed = new Set<string>();
  for (const e of edges) {
    const i = e.a,
      j = e.b;
    const a = P[i],
      b = P[j];

    // ── edges that LEAVE the open namespace ────────────────────────
    // Terminate them on the frame rather than at the far node. Inside
    // an open namespace the far node is a dot at a collapsed group
    // centre, usually off screen, so the line read as going nowhere —
    // and the reader lost the fact that this namespace is connected to
    // anything at all. The frame is the honest proxy: these really do
    // leave through its boundary.
    // Tested BEFORE the fold, deliberately. Folding is a NODE-level
    // answer: it removes a fan of identical lines and restates each as
    // a chip on the card it belongs to. The frame is the GROUP-level
    // answer to a different question — what does this namespace reach?
    // Suppressing a crossing edge here because its node-level form was
    // folded is what made an opened namespace look self-contained, with
    // its links to the rest of the cluster simply gone. Same reasoning
    // that brought the collapsed-overview web back.
    // A node in no group cannot take the frame-port route: the port is named
    // for the group on the far side, so there has to be one.
    const ga = a.gi,
      gb = b.gi;
    if (fenceRect && (ga === active) !== (gb === active) && groups[ga === active ? gb : ga]) {
      const insideIdx = ga === active ? i : j;
      const foreignGi = ga === active ? gb : ga;
      const inside = P[insideIdx];
      if (inside.m > 0.05) {
        let port = framePorts.get(foreignGi);
        if (!port) {
          const gc = groups[foreignGi];
          const p0 = framePort(fenceRect, gc.sx, gc.sy);
          framePorts.set(foreignGi, (port = { px: p0.px, py: p0.py, n: 0 }));
        }
        port.n++;
        const al = 0.26 * Math.min(1, inside.m);
        if (al > 0.006) {
          ctx.strokeStyle = `rgba(143,180,201,${al.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(inside.sx, inside.sy);
          ctx.lineTo(port.px, port.py);
          ctx.stroke();
          edgeHits.push({
            t: "edge",
            id: e.id,
            ax: inside.sx,
            ay: inside.sy,
            bx: port.px,
            by: port.py,
          });
        }
      }
      continue;
    }

    const fold = e.fold;
    if (fold <= 0.01) continue;
    const open = Math.max(a.m, b.m),
      shut = Math.min(a.m, b.m);
    if (open <= 0.05) continue; // both closed: groupEdges has it
    if (shut > 0.05) {
      const al = shut * 0.3 * fold;
      if (al <= 0.006) continue;
      ctx.strokeStyle = `rgba(${a.c[0]},${a.c[1]},${a.c[2]},${al.toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
      edgeHits.push({ t: "edge", id: e.id, ax: a.sx, ay: a.sy, bx: b.sx, by: b.sy });
      continue;
    }
    const near = a.m >= b.m ? a : b;
    const far = a.m >= b.m ? b : a;
    const farGi = a.m >= b.m ? b.gi : a.gi;
    const key = `${a.m >= b.m ? i : j}:${farGi}`;
    if (drawnMixed.has(key)) continue;
    drawnMixed.add(key);
    const al = (open - shut) * 0.21 * fold;
    if (al <= 0.006) continue;
    ctx.strokeStyle = `rgba(143,180,201,${al.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(near.sx, near.sy);
    ctx.lineTo(far.sx, far.sy);
    ctx.stroke();
    edgeHits.push({ t: "edge", id: e.id, ax: near.sx, ay: near.sy, bx: far.sx, by: far.sy });
  }

  // Nodes first in the array as well as in the test — cheap insurance if
  // the ordering assumption in the pointer handler is ever relaxed.
  const hits = nodeHits.concat(edgeHits);

  // ── frame ports ────────────────────────────────────────────────────
  // A line stopping at the boundary with nothing written on it is worse
  // than no line: it says "something is out there" and refuses to say
  // what. Each port is named for the group it leads to and counts the
  // edges it carries, so the coalesced form states exactly what the
  // twelve separate lines would have.
  if (fenceRect && framePorts.size) {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    const pfs = Math.max(9, CARD_FS * 0.62);
    ctx.font = `500 ${pfs.toFixed(1)}px ui-monospace, "JetBrains Mono", monospace`;
    ctx.textBaseline = "middle";
    for (const [gi, port] of framePorts) {
      const g = groups[gi];
      if (!g) continue;
      const label = `${g.name} ×${port.n}`;
      const tw = ctx.measureText(label).width;
      // Outside the frame, on the side the port sits on, so the badge
      // never covers the namespace it is pointing away from.
      const left = port.px < (fenceRect.x0 + fenceRect.x1) / 2;
      const bx = left ? port.px - tw - 12 : port.px + 8;
      const by = port.py - pfs * 0.9;
      ctx.globalAlpha = Math.min(1, unfold * 1.6) * 0.9;
      ctx.fillStyle = "rgba(8,12,18,0.86)";
      ctx.beginPath();
      ctx.roundRect(bx, by, tw + 8, pfs * 1.8, 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${g.c[0]},${g.c[1]},${g.c[2]},0.5)`;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = `rgba(${g.c[0]},${g.c[1]},${g.c[2]},0.95)`;
      ctx.fillRect(bx, by + 2, 1.6, pfs * 1.8 - 4);
      ctx.fillStyle = "rgba(214,224,233,0.92)";
      ctx.fillText(label, bx + 6, by + pfs * 0.9);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    ctx.globalCompositeOperation = "lighter";
  }

  const glow = (sx: number, sy: number, rad: number, c: RGB, al: number) => {
    const [r, g, b] = c;
    // 6x was most of the smear — a glow six times the dot buries its neighbours.
    const grd = ctx.createRadialGradient(sx, sy, 0, sx, sy, rad * 3.4);
    grd.addColorStop(0, `rgba(${r},${g},${b},${(al * 0.95).toFixed(3)})`);
    grd.addColorStop(0.3, `rgba(${r},${g},${b},${(al * 0.2).toFixed(3)})`);
    grd.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grd;
    ctx.beginPath();
    ctx.arc(sx, sy, rad * 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${(al * 0.85).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, Math.max(0.6, rad * 0.5), 0, Math.PI * 2);
    ctx.fill();
  };

  groups.forEach(g => {
    const a = 1 - g.t;
    if (a <= 0.01) return;
    glow(g.sx, g.sy, (3.0 + Math.sqrt(g.n) * 1.5) * gScale * 1.5 * a, g.c, a * 0.85);
  });

  const order = P.map((_, i) => i).sort((a, b) => P[b].z - P[a].z);
  for (const i of order) {
    const p = P[i];
    if (p.m <= 0.01) continue;
    const pulse = s.time === null ? 1 : 0.86 + 0.14 * Math.sin(s.time * 1.4 + i);
    // glow dims as the card takes over, so the two do not stack into mush
    glow(p.sx, p.sy, p.r * gScale * 1.45 * pulse, p.c, p.m * 0.9 * (1 - cardT * 0.5));
  }

  ctx.globalCompositeOperation = "source-over";

  // ── service cards ───────────────────────────────────────────────────
  // A glowing dot says "something is here"; a card says WHAT. Once the
  // bloom is done there is room to name things, so each node resolves
  // into a small labelled card — the last step of the semantic zoom:
  // shape, then services, then identity.
  if (cardT > 0.01) {
    ctx.textBaseline = "middle";
    // Depth cull: label the FOREGROUND only. A card occluded by another
    // card carries no information and costs legibility, so the far half
    // stays a glowing dot. Threshold is relative to the frame's own depth
    // range so it holds at any zoom.
    // Depth cull exists so a dense overview does not become a pile of
    // overlapping labels. Inside the OPEN namespace that reasoning is
    // inverted: the whole point of stopping here is to read what is in
    // it, and culling a fenced package leaves fences containing
    // unlabelled dots. So the cull applies only outside the active group.
    //
    // 0.45 -> 0.18. The snapshot lost a third of its nodes when the data
    // source changed, so a cull tuned for the denser field was hiding
    // most of a sparse one: whole namespaces reduced to anonymous dots
    // with no way to tell what they were. Still a cull, because the
    // overview genuinely does stack labels, just a far gentler one.
    const ks = P.map(q => q.k).sort((a, b) => a - b);
    const kCut = ks[Math.floor(ks.length * 0.18)] ?? 0;
    const openGi = active;
    for (const i of order) {
      const p = P[i];
      if (p.m <= 0.12) continue;
      if (p.k < kCut && p.gi !== openGi) continue;
      const a = cardT * p.m;
      const sc = Math.max(0.9, Math.min(1.2, gScale));
      const fs = CARD_FS * sc;
      ctx.font = `500 ${fs.toFixed(1)}px ui-monospace, "JetBrains Mono", monospace`;
      const label = cardLabel(p.label);
      const tw = ctx.measureText(label).width;
      const padX = 6 * sc,
        h = fs + 8 * sc,
        w = tw + padX * 2 + 7 * sc;
      const x = p.sx + 7 * sc,
        y = p.sy - h / 2;

      ctx.globalAlpha = a;
      ctx.fillStyle = "rgba(8,12,18,0.82)";
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${p.c[0]},${p.c[1]},${p.c[2]},0.5)`;
      ctx.lineWidth = 1;
      ctx.stroke();
      // kind-coloured leading rule: the tier is readable without the legend
      ctx.fillStyle = `rgba(${p.c[0]},${p.c[1]},${p.c[2]},0.95)`;
      ctx.fillRect(x, y + 2, 1.6 * sc, h - 4);
      ctx.fillStyle = "rgba(232,237,242,0.93)";
      ctx.fillText(label, x + padX + 2 * sc, y + h / 2);

      // ── chips: the satellites folded into this card at EITHER end ──
      // The row is the union across the stop boundary, and each chip's
      // alpha is its own docking progress, so the hand-off runs in both
      // directions: one folding in fades up as its node flies into the
      // card, one being released fades out over the same travel its node
      // fades in. Taking the row from the destination alone made that
      // true only on fold-in.
      //
      // Both directions share ONE window now — the caller docks on the
      // destination's `unfold` either way — so the exchange happens inside
      // the frames where the card is actually up to be read, rather than
      // half of it resolving while the namespace was still a dot.
      const chips = s.chips.get(p.id);
      if (chips && chips.length) {
        const cfs = fs * 0.78;
        ctx.font = `500 ${cfs.toFixed(1)}px ui-monospace, "JetBrains Mono", monospace`;
        const ch = cfs + 5 * sc;
        let cx = x;
        const cy2 = y + h + 2 * sc;
        // Four, then a count. A card wearing eleven chips is the fan
        // problem again at a smaller scale.
        const SHOWN = 4;
        for (const chip of chips.slice(0, SHOWN)) {
          const si = byId.get(chip.sat);
          const t = si === undefined ? 1 : P[si].dock.t;
          if (t <= 0.01) continue;
          // Same middle-out shortening as a card, on a shorter budget. Chips
          // are MORE prone to the collision a tail ellipsis causes, not less:
          // a row of chips is a row of satellites of one owner, so they share
          // the owner's name as a prefix almost by construction.
          const ct = middleEllipsis(chip.label, CHIP_LABEL_MAX);
          const ctw = ctx.measureText(ct).width;
          const cw = ctw + 8 * sc;
          ctx.globalAlpha = a * t;
          ctx.fillStyle = "rgba(8,12,18,0.72)";
          ctx.beginPath();
          ctx.roundRect(cx, cy2, cw, ch, 2);
          ctx.fill();
          ctx.strokeStyle = `rgba(${chip.c[0]},${chip.c[1]},${chip.c[2]},0.42)`;
          ctx.stroke();
          ctx.fillStyle = `rgba(${chip.c[0]},${chip.c[1]},${chip.c[2]},0.92)`;
          ctx.fillText(ct, cx + 4 * sc, cy2 + ch / 2);
          cx += cw + 3 * sc;
        }
        if (chips.length > SHOWN) {
          ctx.globalAlpha = a * 0.7;
          ctx.fillStyle = "rgba(176,190,204,0.9)";
          ctx.fillText(`+${chips.length - SHOWN}`, cx + 2 * sc, cy2 + ch / 2);
        }
      }
      ctx.globalAlpha = 1;
    }
  }

  // ── the fence ───────────────────────────────────────────────────────
  // A drawn boundary around the open namespace. Without it an expanded
  // group just reads as "the graph moved"; the fence says THIS set, and
  // the tab names it, so the expansion is legible as a containment
  // relationship rather than a camera accident.
  if (active >= 0 && groups[active] && unfold > 0.08 && s.fenced) {
    const ms = membersOf[active].map(i => P[i]).filter(q => q && q.m > 0.12);
    if (ms.length) {
      // Reusable, because the hierarchy is drawn at two levels now: the
      // namespace outside, each package inside.
      const boxOf = (pts: typeof ms) => {
        let x0b = Infinity,
          x1b = -Infinity,
          y0b = Infinity,
          y1b = -Infinity;
        for (const q of pts) {
          if (q.sx < x0b) x0b = q.sx;
          if (q.sx > x1b) x1b = q.sx;
          if (q.sy < y0b) y0b = q.sy;
          if (q.sy > y1b) y1b = q.sy;
        }
        return [x0b, y0b, x1b, y1b] as const;
      };
      const fence = (
        x0b: number,
        y0b: number,
        x1b: number,
        y1b: number,
        col: RGB,
        label: string,
        al2: number,
        tick: number,
        dash: number[]
      ) => {
        ctx.save();
        ctx.globalAlpha = al2;
        ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},0.5)`;
        ctx.lineWidth = 1;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.roundRect(x0b, y0b, x1b - x0b, y1b - y0b, 4);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},0.95)`;
        ctx.lineWidth = 1.3;
        for (const [cx2, cy2, dx, dy] of [
          [x0b, y0b, 1, 1],
          [x1b, y0b, -1, 1],
          [x0b, y1b, 1, -1],
          [x1b, y1b, -1, -1],
        ] as const) {
          ctx.beginPath();
          ctx.moveTo(cx2 + dx * tick, cy2);
          ctx.lineTo(cx2, cy2);
          ctx.lineTo(cx2, cy2 + dy * tick);
          ctx.stroke();
        }
        if (label) {
          ctx.font = '500 10px ui-monospace, "JetBrains Mono", monospace';
          const tw3 = ctx.measureText(label).width;
          ctx.fillStyle = "rgba(6,8,12,0.92)";
          ctx.fillRect(x0b, y0b - 17, tw3 + 14, 16);
          ctx.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},0.5)`;
          ctx.lineWidth = 1;
          ctx.strokeRect(x0b + 0.5, y0b - 16.5, tw3 + 13, 15);
          ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},0.95)`;
          ctx.fillText(label, x0b + 7, y0b - 8.5);
        }
        ctx.restore();
        ctx.globalAlpha = 1;
      };

      let a0 = Infinity,
        a1 = -Infinity,
        b0 = Infinity,
        b1 = -Infinity;
      for (const q of ms) {
        if (q.sx < a0) a0 = q.sx;
        if (q.sx > a1) a1 = q.sx;
        if (q.sy < b0) b0 = q.sy;
        if (q.sy > b1) b1 = q.sy;
      }
      // The right edge has to clear the cards, which hang off their node.
      const padIn = 26;
      const gRef = groups[active];
      const al = Math.min(1, unfold * 1.4) * 0.85;

      // ── level 3: one fence per package ──────────────────────────────
      // Drawn FIRST so the namespace fence reads as the outer container.
      // This is what the operator was missing: catalyst-data is not a
      // flat bag of eleven nodes, it is four packages plus the runtime
      // that backs them, and the drawing now says which is which.
      if (gRef.subs.length > 1) {
        const inner = 13;
        gRef.subs.forEach((sub, si) => {
          const pts = membersOf[active]
            .filter(i2 => P[i2].sg === si)
            .map(i2 => P[i2])
            .filter(q => q && q.m > 0.12);
          if (pts.length < 1) return;
          const [sx0, sy0, sx1, sy1] = boxOf(pts);
          fence(
            sx0 - inner,
            sy0 - inner - 4,
            sx1 + s.cardReserve + 8,
            sy1 + inner,
            // A muted bucket is scenery, so it is drawn in the steel the
            // rest of the infrastructure uses, not the group accent.
            sub.muted ? STEEL : gRef.c,
            `${sub.key}${sub.muted ? "" : `  ${sub.n}`}`,
            al * (sub.muted ? 0.45 : 0.8),
            7,
            [3, 3]
          );
        });
      }

      // ── level 2: the namespace ──────────────────────────────────────
      a0 -= padIn;
      b0 -= padIn + 20;
      b1 += padIn;
      a1 += s.cardReserve + 16;
      fence(a0, b0, a1, b1, gRef.c, `${gRef.name}  ${gRef.n}`, al, 11, [5, 4]);
    }
  }

  // ── hover ring ──────────────────────────────────────────────────────
  // Drawn after the cards so it is never buried, and sized off gScale so
  // it tracks the glyphs rather than the fit.
  // A hovered EDGE is restated brightly along its own segment. Looked
  // up from the published hit targets rather than recomputed, so the
  // highlight lands exactly on the line the pointer tested against.
  if (hover.id?.startsWith("edge:")) {
    const h = hits.find(x => x.t === "edge" && x.id === hover.id);
    if (h && h.t === "edge") {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = "rgba(232,237,242,0.75)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(h.ax, h.ay);
      ctx.lineTo(h.bx, h.by);
      ctx.stroke();
      ctx.restore();
    }
  }
  // Position the card for an EDGE. The block below only ever matched a
  // node, so the edge card — a different JSX branch, freshly mounted at
  // the CSS default of top:0/left:0 with no transform — rendered in the
  // corner of the viewport, nowhere near the line being hovered.
  if (hover.id?.startsWith("edge:")) {
    const h = hits.find(x => x.t === "edge" && x.id === hover.id);
    const el = hover.tip;
    if (h && h.t === "edge" && el) {
      placeTip(el, (h.ax + h.bx) / 2, (h.ay + h.by) / 2, W, H);
    }
  }
  if (hover.id) {
    const h = P.find(q => q.id === hover.id);
    if (h) {
      const rr = Math.max(7, h.r * gScale * 1.9);
      ctx.save();
      ctx.strokeStyle = `rgba(${h.c[0]},${h.c[1]},${h.c[2]},0.9)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(h.sx, h.sy, rr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(h.sx, h.sy, rr + 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      if (hover.tip) placeTip(hover.tip, h.sx, h.sy, W, H);
    }
  }

  // ── collapsed group labels ──────────────────────────────────────────
  // The collapsed state was 22 anonymous blobs. Naming them makes the
  // first thing a visitor sees legible instead of decorative.
  groups.forEach(g => {
    const a = (1 - g.t) * (1 - cardT);
    if (a <= 0.04) return;
    const fs = 10;
    ctx.globalAlpha = a * 0.85;
    ctx.font = `500 ${fs}px ui-monospace, "JetBrains Mono", monospace`;
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(232,237,242,0.9)";
    ctx.fillText(g.name, g.sx, g.sy + 20);
    ctx.font = `500 ${fs - 1.5}px ui-monospace, monospace`;
    ctx.fillStyle = `rgba(${g.c[0]},${g.c[1]},${g.c[2]},0.85)`;
    ctx.fillText(`${g.n}`, g.sx, g.sy + 32);
    ctx.textAlign = "left";
    ctx.globalAlpha = 1;
  });

  return hits;
}

/* ── the component ───────────────────────────────────────────────────────── */
