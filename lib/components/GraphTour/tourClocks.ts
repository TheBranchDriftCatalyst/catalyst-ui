/* ═══════════════════════════════════════════════════════════════════════════
   TOUR TIME — the clocks a move runs on, and the gain the camera eases with
   ═══════════════════════════════════════════════════════════════════════════

   Two things, both about time, both previously inline in `PlanView`'s render
   closure and therefore unassertable. `frameGain` is at the bottom; the
   travel clocks are the bulk of the file and come first.

   One move between two stops drives five things: where the camera is, how
   open the DESTINATION namespace is, how open the one being LEFT is, which
   satellites are folded into which cards, and how visible the node cards are.
   All five used to read the same eased `travel`, and that single clock is
   what spent the tour's most expensive asset at its least legible moment.

   WHAT THE SHARED CLOCK PRODUCED. Card alpha was `max(travel, 1 - travel)`,
   an expression that CANNOT drop below 0.5 anywhere in the move — its
   minimum is at travel 0.5, which is exactly where `sin(PI * rawT)` puts the
   pull-back arc at its widest. So a real namespace unfolding into named
   services was always half-drawn over the widest shot of the field: two
   groups' worth of cards at a quarter alpha each, stacked, unreadable, at
   arc apogee. And because the unfold finished WITH the camera move, every
   arrival landed on a scene that had already finished happening.

   WHAT REPLACES IT. The camera keeps `travel`. The content gets two clocks
   that do not overlap:

     rawT   0 ─────────── 0.45 ──────── 0.55 ─────────── 1
     refold [=== 1 -> 0 ===]                               outgoing closes
     unfold                              [=== 0 -> 1 ===]  incoming opens
     camera [========== travel, the whole way ==========]

   Between the two windows the field is a constellation of labelled dots and
   the camera is at arc apogee — which is the frame the arc exists to show.
   The unfold then happens on arrival, where the camera is close enough to
   read it.

   ── why these take rawT and not the eased travel ─────────────────────────
   The motion review sketched these windows over `travel`, i.e. over
   ease(rawT). Composing the easing twice is the wrong curve: ease(ease(t))
   is so flat at the ends that `(travel - 0.55) / 0.45` reaches 0.956 by
   rawT 0.775, so the unfold would be all but finished a quarter of the move
   before arrival — reintroducing the defect in a milder form. Windowing the
   LINEAR playhead and easing once puts unfold at 0.5 exactly halfway through
   its own window, which is what "the unfold happens on arrival" requires.

   Pure, and separate from `PlanView` because that file cannot be unit
   tested: the expression this replaces was a one-line `Math.max` buried in a
   1100-line render closure, and its minimum of 0.5 was therefore something
   nobody could assert on.
   ═══════════════════════════════════════════════════════════════════════ */

/** Smootherstep, not smoothstep. Smoothstep's second derivative is
 *  discontinuous at both ends, which on a camera move reads as a small kick
 *  at departure and arrival. Drop-in; nothing else retunes. */
export const ease = (t: number): number =>
  t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (t * 6 - 15) + 10);

/* `ease` IS THE CLAMP, and there is deliberately no second one.
 *
 * This file was written with a `clamp01` helper wrapped around each window
 * before `ease` saw it. A mutation pass replaced that helper with the
 * identity and every test still passed — correctly, because `ease` already
 * pins everything outside 0..1 and all four published clocks pass through it.
 * The helper could not be observed, so it was not a guard, it was a second
 * expression of a property `ease` owns. Removed rather than given a test that
 * could not have distinguished it either. */

/** Where the outgoing namespace has finished folding away, in raw travel. */
export const REFOLD_END = 0.45;
/** Where the incoming namespace starts to open, in raw travel. Strictly
 *  greater than `REFOLD_END`, and the gap between them is the apogee frame:
 *  nothing is unfolding, so the pull-back shows the field it is crossing. */
export const UNFOLD_START = 0.55;

/** The four clocks one frame of a move needs. */
export interface TravelClocks {
  /** The camera's clock — eased raw travel, 0 at departure, 1 on arrival.
   *  Position, extent, zoom and anchor all still ride this, together, which
   *  is what keeps the move a move. */
  travel: number;
  /** How open the DESTINATION namespace is. 0 until `UNFOLD_START`. */
  unfold: number;
  /** How far the OUTGOING namespace has folded away: 0 at departure, 1 by
   *  `REFOLD_END`. Callers want `1 - refold` for "how open it still is",
   *  which is why this is the progress of the fold and not the openness. */
  refold: number;
  /** How much of the way the node cards are in. The union of the two
   *  namespaces that have cards on this frame, so a card is as visible as
   *  the namespace it belongs to and no more. */
  cardT: number;
}

/** The clocks outside the tour, where there is no move at all: the camera has
 *  not departed, nothing is open, and no card is up. `refold` reads 1 because
 *  "fully folded away" is what an absent outgoing namespace amounts to —
 *  nothing reads it there, and 0 would mean the opposite. */
export const CLOCKS_AT_REST: TravelClocks = { travel: 0, unfold: 0, refold: 1, cardT: 0 };

/** Resolve the clocks for a raw (UN-eased) travel position.
 *
 *  `hasPrev` is whether there is an outgoing namespace at all. On the opening
 *  push there is not — the camera flies in from the wide overview — so there
 *  is nothing to fold away and nothing for `cardT` to carry out of the frame.
 *  Passing true with no previous group would hold `cardT` at 1 for the first
 *  45% of a move that has no cards to show yet. */
export function travelClocks(rawT: number, hasPrev: boolean): TravelClocks {
  const refold = ease(rawT / REFOLD_END);
  const unfold = ease((rawT - UNFOLD_START) / (1 - UNFOLD_START));
  return {
    travel: ease(rawT),
    unfold,
    refold,
    cardT: Math.max(unfold, hasPrev ? 1 - refold : 0),
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   FRAME-RATE-CORRECT EASING GAIN
   ═══════════════════════════════════════════════════════════════════════════

   `PlanView` eases three values toward a target — the scroll depth and the
   two axes of pointer parallax — as `v += (target - v) * k`. `k` was a
   constant PER FRAME, which makes the time constant of all three a function
   of the display: on a 120Hz panel the camera converged in half the
   wall-clock time it took on a 60Hz one, and on 144Hz in 40% of it. How much
   the camera lags the scroll — the single most felt property of the whole
   tour — was a property of the reader's hardware.

   Retention has to be exponential in TIME, not in frames. Surviving `dt`
   seconds means surviving `dt * 60` frames' worth of decay at the rate the
   constants were tuned at, so at exactly 60fps this returns `perFrameAt60`
   unchanged and nothing about the existing feel moves. That identity is also
   what keeps the before/after runs in `.superpowers/sdd/PLAN/step-17-shots/`
   comparable, since the harness ticks a fixed 1/60s.
   ═══════════════════════════════════════════════════════════════════════ */

/** The gain to use this frame for a lerp whose constant was chosen at 60fps.
 *
 *  DELIBERATELY NOT CLAMPED AT THE TOP. Returning to a background tab hands
 *  this a `dt` of minutes; the gain saturates at 1 and the camera is simply
 *  where the scroll already is on the first visible frame. Clamping `dt`
 *  would instead make it visibly chase a scroll position the reader set long
 *  ago, which is the cut this easing exists to avoid.
 *
 *  A negative or zero `dt` yields 0 — no movement for that frame — rather
 *  than a gain above 1, which would overshoot the target and ring. */
export const frameGain = (perFrameAt60: number, dt: number): number =>
  1 - Math.pow(1 - perFrameAt60, Math.max(0, dt) * 60);
