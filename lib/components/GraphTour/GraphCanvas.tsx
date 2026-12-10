import { useEffect, useRef } from "react";
import { drawScene, type HitTarget, type Scene } from "./graphScene";

const HOVER_RADIUS = 26;
const CARD_REACH = 14;
const EDGE_HOVER_RADIUS = 9;

/** What a caller returns for one frame.
 *
 *  `alpha` is published even when there is no scene, because a layer can be
 *  fading out while it has stopped drawing: the tour's canvas keeps its last
 *  pixels past the exit and simply becomes invisible. A null scene therefore
 *  means "leave the canvas alone this frame", NOT "clear it". */
export interface GraphFrame {
  alpha: number;
  scene: Scene | null;
}

/** The per-frame callback. `t` is seconds since the loop started. */
export type GraphCanvasFrame = (f: {
  ctx: CanvasRenderingContext2D;
  W: number;
  H: number;
  t: number;
}) => GraphFrame;

export interface GraphCanvasProps {
  /** DOM id, for CSS and for the smoke suite's "it actually drew" probe. */
  id?: string;
  className?: string;
  /** Called once per animation frame. Everything about what is drawn comes
   *  from here, which is what keeps scroll, stops and the tour out of this
   *  file.
   *
   *  Identity does NOT tear the loop down. It used to: `frame` was a
   *  dependency of the loop effect, so a caller that builds its callback from
   *  state — which is exactly what the configurator does — got a full
   *  teardown on every control change. `cancelAnimationFrame`, the
   *  `ResizeObserver` disconnected and re-observed, the pointer listener
   *  removed and re-added, `t` reset to 0 so the dot pulse jumped, and
   *  `W`/`H` back to 0 until the fresh observer fired, so the first frame
   *  after every change drew into a zero-size frame. It is held in a ref now
   *  and there is one loop for the component's lifetime. Callers may still
   *  memoise it, and should when building it is expensive. */
  frame: GraphCanvasFrame;
  /** The hover card, so the draw can place it beside what is hovered.
   *
   *  `placeTip` writes a transform in CANVAS coordinates and treats them as
   *  viewport coordinates, which is correct only for a full-viewport fixed
   *  canvas. An in-flow canvas should leave this out and use `onHover`
   *  instead; pointer INPUT is already converted through the canvas rect, so
   *  hit testing works either way. */
  tipRef?: React.RefObject<HTMLElement | null>;
  /** Called when the hovered target changes — a node id, an `edgeHitId`, or
   *  null. The caller decides what a hover MEANS; this file only knows what
   *  the pointer is over. */
  onHover?: (id: string | null) => void;
  /** Where to listen for the pointer. Default `"window"`.
   *
   *  The tour needs `"window"` and nothing else can work for it: its canvas
   *  sits BEHIND a page-spanning shell, so it can never receive a pointer
   *  event of its own however its `pointer-events` is set.
   *
   *  That is wrong for any page with MORE THAN ONE canvas on it. Two
   *  window-listening canvases both hit-test every move and both light up a
   *  hover ring, because neither has any way to know the pointer was over the
   *  other one. An in-flow canvas that can receive its own events passes
   *  `"element"`, and then exactly one of them answers. */
  pointerOn?: "window" | "element";
  /** Redraw only when there is something new to draw. Default true, which is
   *  what a scroll-driven tour needs: its scene changes every frame.
   *
   *  A static surface's scene changes when its INPUTS do, and a caller that
   *  memoises `frame` over those inputs is already telling us when that is —
   *  so with this false the scene is rebuilt and redrawn on a new `frame`
   *  identity or a resize, and otherwise left exactly as it is. Six small
   *  canvases on one page is the case this exists for: all six redrawing an
   *  identical picture sixty times a second is real CPU for no pixels. */
  animate?: boolean;
}

/** The canvas, its resize handling, its animation loop and its hit testing.
 *
 *  Hit testing happens on a WINDOW listener against the projected positions,
 *  not on the canvas element. For the tour that is the only thing that can
 *  work: its canvas sits BEHIND a page-spanning shell, so it can never
 *  receive a pointer event of its own however its `pointer-events` is set.
 *  Client coordinates are converted through the canvas rect, which is a
 *  no-op for a full-viewport fixed layer and what makes an in-flow canvas
 *  work too. */
export function GraphCanvas({
  id,
  className,
  frame,
  tipRef,
  onHover,
  pointerOn = "window",
  animate = true,
}: GraphCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  // Hit targets are written by the render loop and read by the pointer
  // handler. A ref, not state: they change 60x a second and nothing renders
  // from them directly.
  const hits = useRef<HitTarget[]>([]);
  const hoverId = useRef<string | null>(null);
  // Mirrors the canvas opacity for the pointer handler: hovering an
  // invisible layer would pop a card over content the graph has left.
  const alpha = useRef(0);
  const onHoverRef = useRef(onHover);
  const frameRef = useRef(frame);
  const tipHolder = useRef(tipRef);
  const invalidate = useRef<(() => void) | null>(null);

  useEffect(() => {
    onHoverRef.current = onHover;
  }, [onHover]);
  useEffect(() => {
    frameRef.current = frame;
    invalidate.current?.();
  }, [frame]);
  useEffect(() => {
    tipHolder.current = tipRef;
  }, [tipRef]);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d", { alpha: true });
    if (!ctx) return;

    let W = 0,
      H = 0,
      raf: number | null = null,
      t0: number | null = null;
    const schedule = () => {
      if (raf === null) raf = requestAnimationFrame(tick);
    };

    const setHover = (next: string | null) => {
      if (hoverId.current === next) return; // state churn, not a new fact
      hoverId.current = next;
      onHoverRef.current?.(next);
    };

    const ro = new ResizeObserver(() => {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const r = canvas.getBoundingClientRect();
      W = r.width;
      H = r.height;
      canvas.width = Math.max(1, Math.round(W * dpr));
      canvas.height = Math.max(1, Math.round(H * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      schedule();
    });
    ro.observe(canvas);

    const onPointer = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      const cx = e.clientX - box.left,
        cy = e.clientY - box.top;

      // Hit testing against the projected positions on a window listener is
      // not a workaround for a canvas that cannot be clicked — it is the
      // only thing that can work for a background layer, and it costs one
      // pass over the drawn points.
      if (alpha.current < 0.3) {
        setHover(null);
        return;
      }

      // REACHING THE CARD. The node card is anchored to the NODE, not to the
      // pointer (`placeTip(tip, h.sx, h.sy, ...)`), and hover is held only
      // within HOVER_RADIUS of the node centre by this window listener.
      // So moving the mouse onto the card leaves the radius and unmounts the
      // card: the repo link in it was unreachable for every node that has one.
      // Treat "the pointer is inside the mounted card" as still hovering.
      // `.nodecard` stays `pointer-events:none` so it never intercepts events
      // from the canvas layer; `.nc-repo` sets `pointer-events:auto` on the
      // anchor alone, so with the hover retained the click lands.
      //
      // Node cards only. The edge card has nothing to click, so pinning it
      // would change its behaviour for no gain — and `tipRef` is one ref
      // shared by both cards, which is why this has to ask which one is up.
      const held = hoverId.current;
      if (held && !held.startsWith("edge:")) {
        const r = tipHolder.current?.current?.getBoundingClientRect();
        if (
          r &&
          e.clientX >= r.left - CARD_REACH &&
          e.clientX <= r.right + CARD_REACH &&
          e.clientY >= r.top - CARD_REACH &&
          e.clientY <= r.bottom + CARD_REACH
        )
          return;
      }

      // Nodes are tested first and win outright. An edge terminates AT a
      // node, so near any node the two targets overlap completely, and the
      // node is always the more specific answer.
      let best: string | null = null,
        bestD = HOVER_RADIUS * HOVER_RADIUS;
      for (const h of hits.current) {
        if (h.t !== "node") continue;
        const dx = cx - h.sx,
          dy = cy - h.sy;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = h.id;
        }
      }
      if (!best) {
        // Point-to-SEGMENT, not point-to-midpoint: a line is hoverable along
        // its whole length, which is the only behaviour that feels like
        // pointing at the line rather than hunting for its centre.
        let edgeD = EDGE_HOVER_RADIUS * EDGE_HOVER_RADIUS;
        for (const h of hits.current) {
          if (h.t !== "edge") continue;
          const vx = h.bx - h.ax,
            vy = h.by - h.ay;
          const len2 = vx * vx + vy * vy;
          const t =
            len2 < 1e-6
              ? 0
              : Math.max(0, Math.min(1, ((cx - h.ax) * vx + (cy - h.ay) * vy) / len2));
          const dx = cx - (h.ax + vx * t),
            dy = cy - (h.ay + vy * t);
          const d = dx * dx + dy * dy;
          if (d < edgeD) {
            edgeD = d;
            best = h.id;
          }
        }
      }
      setHover(best);
    };
    // Leaving the element has to clear the hover, and ONLY in element mode:
    // the window handler already answers null for a pointer over nothing, so
    // adding this to it would be redundant. In element mode nothing else
    // ever reports the pointer leaving.
    const onLeave = () => setHover(null);
    // Always listen. Gating the whole handler on reduced motion meant readers
    // who prefer it lost the hover cards entirely — they are information, not
    // animation. Any motion a caller wants gated, it gates in its own frame.
    const target: Window | HTMLCanvasElement = pointerOn === "element" ? canvas : window;
    target.addEventListener("pointermove", onPointer as EventListener, { passive: true });
    if (pointerOn === "element") canvas.addEventListener("pointerleave", onLeave);

    const tick = (ts: number) => {
      raf = null;
      t0 ??= ts;
      if (animate) schedule();
      if (!W || !H) return;
      const f = frameRef.current({ ctx, W, H, t: (ts - t0) / 1000 });
      alpha.current = f.alpha;
      canvas.style.opacity = f.alpha.toFixed(3);
      if (f.alpha < 0.3 && hoverId.current) setHover(null);
      // Past the exit the layer is invisible, so there is nothing to draw and
      // nothing to clear: the pixels are simply not visible.
      if (!f.scene) {
        hits.current = [];
        return;
      }
      hits.current = drawScene(ctx, W, H, f.scene, {
        id: hoverId.current,
        tip: tipHolder.current?.current ?? null,
      });
      if (!animate && hoverId.current && !hits.current.some(hit => hit.id === hoverId.current)) {
        setHover(null);
      }
    };
    invalidate.current = schedule;
    schedule();

    return () => {
      invalidate.current = null;
      if (raf !== null) cancelAnimationFrame(raf);
      ro.disconnect();
      target.removeEventListener("pointermove", onPointer as EventListener);
      canvas.removeEventListener("pointerleave", onLeave);
    };
    // ONE loop for the component's lifetime. `frame`, `tipRef` and `onHover`
    // all reach it through refs; `pointerOn` and `animate` are structural
    // choices a caller makes once. See `GraphCanvasProps.frame`.
  }, [pointerOn, animate]);

  return <canvas ref={ref} id={id} className={className} aria-hidden="true" />;
}
