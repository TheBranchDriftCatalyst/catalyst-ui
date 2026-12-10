import type { CSSProperties } from "react";

/** Timing for the plan view's scroll choreography — one place to tune it.
 *
 *  Three phases that must NOT overlap, which is the whole reason this is
 *  centralised. First the CSS pane-fade ran across the full scroll while the
 *  canvas was still blooming, so the graph resolved into 74 services exactly
 *  as the pane went invisible. Over-correcting then removed the exit entirely
 *  and the graph stopped flowing up and out. Both failures are one bug: two
 *  timelines tuned independently.
 *
 *    0 ────── BLOOM ────── │ ── HOLD ── │ ───── EXIT ─────  1
 *           groups expand  │ fully read │  flows up + out
 *
 *  All values are fractions of the scroll through `.zoomstage`.
 */
export interface PlanTiming {
  /** When the first group starts expanding. */
  bloomStart: number;
  /** When the LAST group finishes expanding. Nothing fades before this. */
  bloomEnd: number;
  /** How long a single group takes to expand. Shorter = snappier pops. */
  groupSpan: number;
  /** When the pane begins travelling up and out. Must be >= bloomEnd. */
  exitStart: number;
  /** How far the pane rises on exit, in viewport heights. */
  exitRise: number;
  /** How much the pane scales on exit. */
  exitScale: number;
  /** Stage height as a multiple of the viewport — the scroll distance the
   *  whole sequence spans. DERIVED from the tour's total WEIGHT by
   *  `stageHeight()`; this is the floor for a tour with no stops. */
  stageVh: number;

  /** Scroll fraction where the guided tour begins. Before it the field is a
   *  collapsed overview — every namespace one dot — which is the "plan view"
   *  the section is named for. */
  tourStart: number;
  /** Where the last stop releases and the exit takes over. */
  tourEnd: number;
  /** Share of each stop spent TRAVELLING to it; the rest is a hold with the
   *  card up. Too low and the camera snaps; too high and it never rests. */
  travelFrac: number;
  /** How far in the camera pushes at a stop, as a multiple of the overview
   *  fit. This is what makes one namespace legible instead of all 22. */
  focusZoom: number;
  /** Viewport-heights of scroll per unit of tour WEIGHT, used to derive stage
   *  height. Called `vhPerStop` until it was noticed that `stageHeight()` is
   *  handed the total weight and never a count — so a `weight: 1.6` stop was
   *  already buying 1.6x the scroll while the name claimed otherwise.
   *  A tour overrides this with `Tour.vhPerWeight`; this is the default. */
  vhPerWeight: number;
}

/** Stage height for a tour's total weight. The tour must not get faster as it
 *  gets longer, so scroll distance scales with the itinerary rather than being
 *  a constant everything is squeezed into. `vhPerWeight` overrides the global
 *  pace for one tour; pass null/undefined to inherit it. */
export function stageHeight(weight: number, t: PlanTiming, vhPerWeight?: number | null): number {
  return t.stageVh + Math.max(0, weight) * (vhPerWeight ?? t.vhPerWeight);
}

/** Publishes the stage height to CSS.
 *
 *  It used to publish the exit tunables too, so the pane's exit and the
 *  canvas's bloom could read one source. The pane is gone — liftoff is
 *  computed from `dolly` in the renderer now — and nothing has consumed
 *  `--exit-start`, `--exit-rise` or `--exit-scale` since. Three custom
 *  properties nobody reads are three invitations to tune the wrong knob. */
export function timingVars(t: PlanTiming, weight = 0, vhPerWeight?: number | null): CSSProperties {
  return {
    "--stage-vh": `${(stageHeight(weight, t, vhPerWeight) * 100).toFixed(0)}vh`,
  } as CSSProperties;
}
