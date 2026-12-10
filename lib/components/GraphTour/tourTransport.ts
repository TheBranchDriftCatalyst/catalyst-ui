import type { PlanTiming } from "./timing";
import type { CompiledStop } from "./tourModel";

/* ═══════════════════════════════════════════════════════════════════════════
   TRANSPORT — "stop 7, a third of the way in" as a scroll depth
   ═══════════════════════════════════════════════════════════════════════════

   The configurator drives the playhead instead of scrolling to it. That is
   the whole reason it is an overlay on the real tour rather than a separate
   page: `/stops` achieved isolation by leaving the render behind, so you
   tuned something that was not the thing you were tuning. Driving the
   playhead gets isolation without giving up the real camera.

   THREE SPACES, and keeping them straight is the entire job of this file:

     local    0..1 within ONE stop. What a scrub control moves.
     tour     0..1 across the whole itinerary. `playheadAt` reads this, and
              stop boundaries live here as `t0`/`t1`, derived from weights.
     dolly    0..1 of the scroll through `.zoomstage`. What the camera reads.

   They are not interchangeable and two of the three are not uniform: a
   `weight: 1.6` stop owns a wider slice of tour space than a `weight: 0.8`
   one, and the tour occupies only `[tourStart, tourEnd]` of the dolly. Doing
   this conversion by eye is how a scrub lands one stop away from the stop
   its own label names.
   ═══════════════════════════════════════════════════════════════════════ */

/** Where in one stop the playhead sits. `local` is clamped into the stop, so
 *  a transport can hold any moment of any stop and nothing else. */
export interface Transport {
  /** Index into the COMPILED stops — the ones that survived the facade, not
   *  the authored array. A dropped stop has no playhead to be at. */
  stop: number;
  /** 0..1 through that stop: 0 is the first frame of its travel, 1 its last
   *  frame of hold. */
  local: number;
}

/** The last representable position inside a stop.
 *
 *  `playheadAt` selects with `t >= s.t0 && t < s.t1` — half open, because a
 *  closed interval would make every boundary belong to two stops. So local 1
 *  maps to exactly `t1`, which is the NEXT stop's first frame: a scrub
 *  dragged to its right-hand end would jump the selector forward by one and
 *  then be unable to come back, since the control would re-read as the next
 *  stop at 0. Stopping a hair short keeps the last frame of a stop
 *  addressable and belonging to that stop. */
const LAST_INSIDE = 1 - 1e-6;

/** Tour-space playhead for a transport position.
 *
 *  Stop widths come from the compiled `t0`/`t1`, which are derived from the
 *  weights — never from `index / stops.length`. A uniform division would put
 *  a scrub at the right place on a tour where every weight is 1 and the
 *  wrong place on this one, which is the kind of bug that looks like a
 *  rounding error and is a missing concept. */
export function tourTimeOf(stops: readonly CompiledStop[], tr: Transport): number {
  if (!stops.length) return 0;
  const i = Math.min(stops.length - 1, Math.max(0, Math.round(tr.stop)));
  const s = stops[i];
  const local = Math.min(LAST_INSIDE, Math.max(0, tr.local));
  return s.t0 + local * (s.t1 - s.t0);
}

/** Scroll depth for a tour-space playhead. */
export function dollyOfTourTime(timing: PlanTiming, t: number): number {
  return timing.tourStart + t * tourSpan(timing);
}

function tourSpan(timing: PlanTiming) {
  return Math.max(0.01, timing.tourEnd - timing.tourStart);
}

export function tourTimeAtDolly(timing: PlanTiming, dolly: number) {
  return (dolly - timing.tourStart) / tourSpan(timing);
}

/** Scroll depth for a transport position — what the overlay hands the
 *  renderer. Composed from the two above so there is one expression of each
 *  conversion rather than a third that collapses both. */
export function dollyOf(stops: readonly CompiledStop[], timing: PlanTiming, tr: Transport): number {
  const time = tourTimeOf(stops, tr);
  const dolly = dollyOfTourTime(timing, time);
  // Round toward the requested stop when converting back would cross its start.
  return tr.local <= 0 && tourTimeAtDolly(timing, dolly) < time
    ? dolly + Number.EPSILON * Math.max(1, Math.abs(dolly))
    : dolly;
}

/** Which stop a tour-space playhead is in, and where within it.
 *
 *  The inverse of `tourTimeOf`, used to seed the transport from wherever the
 *  reader had actually scrolled to when they switched it on — jumping to
 *  stop 0 instead would throw away the frame they were looking at, which is
 *  usually the frame they opened the overlay to ask about. */
export function transportOfTourTime(stops: readonly CompiledStop[], t: number): Transport {
  if (!stops.length) return { stop: 0, local: 0 };
  const clamped = Math.min(LAST_INSIDE, Math.max(0, t));
  const i = stops.findIndex(s => clamped >= s.t0 && clamped < s.t1);
  const stop = i < 0 ? stops.length - 1 : i;
  const s = stops[stop];
  const span = Math.max(1e-9, s.t1 - s.t0);
  return { stop, local: Math.min(LAST_INSIDE, (clamped - s.t0) / span) };
}

/* THERE IS NO `seedTransport` HERE, and the absence is the fix.
 *
 * The configurator's "drive the playhead" built `{ stop: liveTour.stop,
 * local: 0 }` — the right stop and always the wrong moment, because local 0
 * is the first frame of that stop's TRAVEL. Taking over from a page that was
 * HOLDING therefore threw away the frame the reader had opened the overlay to
 * ask about and replaced it with a camera mid-flight, which is precisely the
 * position the control exists to be able to hold still.
 *
 * A `seedTransport(stops, t)` wrapper was written for it, with a `t < 0`
 * branch for "the page is not in the tour". A mutation pass showed that
 * branch to be unobservable: `transportOfTourTime` clamps, so a negative tour
 * time already resolves to the first frame of stop 0, which is the right
 * answer for "nowhere in the tour". The wrapper was two names for one
 * function and was removed rather than kept with a branch no test could
 * distinguish. `transportOfTourTime` is called directly, which is also what
 * its own doc comment has always said it was for.
 */

/** Step the playhead by `delta` of tour space, carrying across stop
 *  boundaries.
 *
 *  Stepping within `local` would stop dead at each end of a stop, which is
 *  precisely the wrong behaviour: the frames worth stepping through one at a
 *  time are the ones AROUND a boundary, where the camera hands over and
 *  where the hitch at every stop change lived for as long as it did because
 *  nothing could hold a frame there. */
export function step(stops: readonly CompiledStop[], tr: Transport, delta: number): Transport {
  return transportOfTourTime(stops, tourTimeOf(stops, tr) + delta);
}
