import { useMemo, useState } from "react";
import { boundsOf, fitField, projector, type FieldBounds, type FitPads } from "./graphCamera";
import { buildField } from "./graphField";
import { edgeVisible, endsOf, type resolveView } from "./graphOps";
import { pickLayout } from "./layouts";
import { GraphCanvas, type GraphCanvasFrame } from "./GraphCanvas";
import {
  HUE,
  cardLabel,
  cardReserveFor,
  edgeHitId,
  type Chip,
  type Scene,
  type SceneEdge,
  type SceneGroup,
  type SceneNode,
} from "./graphScene";

// Reserve room for full-size cards in the static field.
const PAD = 18;

export function StaticGraph({
  resolved,
  className,
}: {
  resolved: ReturnType<typeof resolveView>;
  className?: string;
}) {
  const [hovered, setHovered] = useState<string | null>(null);
  const frame = useMemo<GraphCanvasFrame>(() => {
    const { view, dirs, dock } = resolved;
    const { placed, groups, edges, edgeMeta, gedges, index } = buildField(
      view,
      pickLayout(undefined)
    );

    // Chips: the other half of docking. Without them folding is pure
    // subtraction and the picture says LESS than before, which on a
    // three-node case means it says nothing at all.
    const chips = new Map<string, Chip[]>();
    for (const e of view.edges) {
      const ends = endsOf(e, dirs);
      if (!ends) continue;
      const d = dock.get(ends.sat);
      if (!d?.docked) continue;
      if (d.dockedTo !== null && d.dockedTo !== ends.owner) continue;
      const n = view.nodes[ends.sat];
      if (!n) continue;
      const arr = chips.get(ends.owner) ?? [];
      // One chip per satellite: an owner with two edges to the same
      // satellite should not wear its name twice.
      if (!arr.some(x => x.sat === ends.sat)) {
        arr.push({ sat: ends.sat, label: n.name, c: HUE(n.kind) });
      }
      chips.set(ends.owner, arr);
    }

    const sceneGroups: SceneGroup[] = groups.map(g => ({
      name: g.name,
      n: g.n,
      c: g.c,
      sx: 0,
      sy: 0,
      // Fully open. A static case has no bloom to be partway through.
      t: 1,
      subs: g.subs.map(s => ({ key: s.key, n: s.n, muted: false })),
    }));
    const sceneEdges: SceneEdge[] = edges.map(([a, b], i) => {
      const edge = edgeMeta[i];
      return { a, b, id: edgeHitId(edge), fold: Number(edgeVisible(edge, dock, dirs)) };
    });

    const YAW = 0.42,
      PITCH = -0.62;

    return ({ ctx, W, H }) => {
      const view = projector({ yaw: YAW, pitch: PITCH, zoom: 1, ox: 0, oy: 0, W, H });
      const unit = placed.map(p => view.unit(p.x, p.y, p.z));
      const reserve = cardReserveFor(
        ctx,
        placed.map(p => cardLabel(p.label))
      );
      const pads: FitPads = {
        left: PAD,
        right: PAD + reserve,
        top: PAD,
        bottom: PAD,
      };
      // A graph with no nodes is a real case here — a case can be edited
      // down to nothing — so the degenerate box is reachable rather than
      // theoretical, and it keeps the camera finite.
      const bounds: FieldBounds = boundsOf(unit) ?? {
        x0: 0,
        x1: 0,
        y0: 0,
        y1: 0,
        w: 1,
        h: 1,
        midX: 0,
        midY: 0,
      };
      const fit = fitField({
        field: bounds,
        // focus 0 frames the whole field, so the frame argument is the field
        // itself and the anchor is ignored. Stated rather than left to be
        // inferred: there is no subject here smaller than everything.
        frame: { x: bounds.midX, y: bounds.midY, w: bounds.w, h: bounds.h },
        focus: 0,
        pads,
        W,
        H,
        anchor: [0.5, 0.5],
        zoomK: 1,
        focusZoom: 1,
      });
      const cam = projector({
        yaw: YAW,
        pitch: PITCH,
        zoom: fit.zoom,
        ox: fit.ox,
        oy: fit.oy,
        W,
        H,
      });

      groups.forEach((g, i) => {
        const q = cam.screen(g.cx, g.cy, g.cz);
        sceneGroups[i].sx = q.sx;
        sceneGroups[i].sy = q.sy;
      });

      const nodes: SceneNode[] = placed.map(p => {
        const d = dock.get(p.id);
        const folded = !!d?.docked;
        // A folded satellite is drawn AT ITS OWNER, the same place the tour
        // leaves it at the end of a fold. Without this the chip appears on
        // the card while the invisible node it came from is still measured
        // somewhere else, and the frame is sized for a node nobody sees.
        const to = folded && d!.dockedTo ? index.get(d!.dockedTo) : undefined;
        const at = to === undefined ? p : placed[to];
        const q = cam.screen(at.x, at.y, at.z);
        return {
          ...q,
          c: p.c,
          r: p.r,
          m: folded ? 0 : 1,
          label: p.label,
          id: p.id,
          gi: p.gi,
          sg: p.sg,
          dock: { t: folded ? 1 : 0, to: d?.dockedTo ?? null },
        };
      });

      const scene: Scene = {
        nodes,
        groups: sceneGroups,
        groupEdges: gedges,
        edges: sceneEdges,
        // No fence and no open group: a static case has no camera committing
        // to one namespace, so there is nothing for a fence to enclose.
        active: -1,
        fenced: false,
        unfold: 1,
        focus: 0,
        cardT: 1,
        gScale: 1,
        // Held still. Nothing here animates, which is also what lets
        // `animate: false` redraw only on a change.
        time: null,
        chips,
        cardReserve: reserve,
      };
      return { alpha: 1, scene };
    };
  }, [resolved]);

  return (
    <>
      <GraphCanvas
        className={className}
        frame={frame}
        onHover={setHovered}
        pointerOn="element"
        animate={false}
      />
      {/* The hover readout, in text. No card: `placeTip` writes canvas
          coordinates and treats them as viewport coordinates, which is
          correct only for a full-viewport fixed canvas. An id is the honest
          thing a static surface can say, and it is also the thing the
          tables beside it are keyed on. */}
      <p
        className="note"
        style={{
          margin: ".2rem 0 0",
          minHeight: "1.2em",
          fontFamily: "var(--font-data)",
          fontSize: "var(--t-fine)",
        }}
      >
        {hovered ?? " "}
      </p>
    </>
  );
}
