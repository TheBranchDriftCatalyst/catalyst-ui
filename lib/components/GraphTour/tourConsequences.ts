import { DEFAULT_HUB_AT } from "./graphOps";
import {
  kindEffects,
  tally,
  type EdgeRow,
  type KindEffect,
  type NodeRow,
  type StopReport,
} from "./stopInspect";

/* ═══════════════════════════════════════════════════════════════════════════
   CONSEQUENCES — what this configuration hides, aggregated BY CAUSE
   ═══════════════════════════════════════════════════════════════════════════

   Step 5 of docs/CONFIGURATOR.md, and the direct answer to how `/stops`
   failed. `/stops` printed one table row per instance. That was correct and
   unreadable: one repo with 114 owners produced 114 rows, each carrying the
   identical sentence, and the reader's job became finding the one row that
   was different. The information was there and nobody could get at it.

   So this groups by REASON, counts, and keeps the instances behind the
   count:

     114 edges folded — repo/talos-homelab is a chip on all 114 owners (hubAt 5)
     106 edges folded — zone/talos00 is a chip on all 106 owners (hubAt 5)
       3 edges drawn

   The per-instance detail is NOT discarded — it is what found the `security`
   and `cloud` bugs — it is just not what you are led with. Every row carries
   its instances for an expansion.

   ── where the facts come from ─────────────────────────────────────────────
   `lib/stopInspect.ts`, unchanged, which is the half of `/stops` worth
   keeping: it takes `resolveDocking`'s own verdict and ATTRIBUTES it, and
   cross-checks its attribution against that verdict so a disagreement is
   surfaced rather than assumed away. Nothing here models a rule. This file
   only decides how to say what that one found.

   WHICH SATELLITES GET THEIR OWN LINE is the one judgement here, and it is
   made by the shape of the data rather than by taste: a HUB is one node
   standing for many edges, so naming it is the whole point — "which node is
   doing this to my picture" is the question. A single-owner fold is one node
   and one edge, so a thousand of them are one fact and get one line between
   them. Group what is uniform, name what dominates.
   ═══════════════════════════════════════════════════════════════════════ */

/** One line of the pane. */
export interface Consequence {
  /** Stable across re-resolutions, so an expanded row stays expanded when a
   *  neighbouring count changes. Derived from the cause, never from an index
   *  into a sorted array. */
  key: string;
  /** What the configuration did. `drawn` is reported too: a pane that showed
   *  only what was hidden could not tell "three edges survive" from "the
   *  snapshot holds three edges", and those have different fixes. */
  effect: "folded" | "drawn";
  /** Edges or nodes. Mixing them in one count was the first draft's mistake:
   *  "117" meaning some edges and some nodes is a number nobody can act on. */
  unit: "edge" | "node";
  n: number;
  /** One sentence, in the graph's own vocabulary. No kind names, namespace
   *  names or counts are written down here — all of them come from the data,
   *  because the ingest's scrubbing is configurable. */
  say: string;
  /** The instances this line stands for, in the order the report produced
   *  them. The detail `/stops` led with, kept and demoted. */
  instances: string[];
}

/** A condition no amount of retuning will fix, or one that means the controls
 *  are not reaching anything. Distinct from a consequence: a consequence is
 *  the configuration working, an alert is a reason it cannot. */
export interface Alert {
  key: string;
  level: "note" | "warn";
  say: string;
}

/** Accumulate rows into one line per cause.
 *
 *  The sentence is taken from the FIRST row of a group and never rewritten.
 *  That is not an optimisation, it is a constraint on the callers: every row
 *  in a group must produce the same sentence, because only one of them will
 *  be read. A group whose rows would disagree is a group that wanted a finer
 *  key — which is exactly the call the hub lines make by keying on the
 *  satellite. An earlier version let the last row overwrite, with a comment
 *  claiming a count "only the last row knows"; no such count exists, and a
 *  mutation flipping first for last could not be told apart. */
class Bucket<Row> {
  private readonly groups = new Map<string, { say: string; rows: Row[] }>();
  add(key: string, say: string, row: Row) {
    let g = this.groups.get(key);
    if (!g) this.groups.set(key, (g = { say, rows: [] }));
    g.rows.push(row);
  }
  entries() {
    return [...this.groups.entries()];
  }
}

const hubAtOf = (row: NodeRow | undefined) => row?.ops.hubAt ?? DEFAULT_HUB_AT;

/** Node consequences: which nodes this configuration draws, and which it
 *  folds away, grouped by the rule that decided. */
function nodeLines(r: StopReport): Consequence[] {
  const b = new Bucket<NodeRow>();
  for (const row of r.nodes) {
    const id = row.node.id;
    switch (row.reason.why) {
      case "chip-everywhere":
        // Named individually: a duplicated satellite is ONE node standing
        // for every edge it has, so "which node" is the actionable fact.
        b.add(
          `chip-all:${id}`,
          row.reason.byDuplicate
            ? `${id} is a chip on all ${row.reason.owners} owners (its kind is duplicated)`
            : `${id} is a chip on all ${row.reason.owners} owners ` + `(hubAt ${row.reason.hubAt})`,
          row
        );
        break;
      case "chip":
        b.add("chip-one", "folded into its single owner's card, with its ownership edge", row);
        break;
      case "shared-below-hub":
        b.add(
          "shared",
          `drawn — shared by several owners but below hubAt ` +
            `${row.reason.hubAt}, so folding into one would erase the others`,
          row
        );
        break;
      case "no-owner":
        // THE distinction this whole surface exists for. An absorbed kind
        // with no edge at all is not a rule declining to fire, it is an
        // absence in the snapshot, and before `/stops` the two were
        // indistinguishable on screen — which is how a stop shipped as four
        // unconnected dots under a card describing four cooperating layers.
        if (row.degree === 0) {
          b.add(
            "no-edges",
            "drawn — absorbed, but the snapshot holds NO edge for it at " +
              "all, so there is no card to fold into. No rule can fix this",
            row
          );
        } else {
          b.add("no-owner", "drawn — absorbed, but no ownership edge names an owner for it", row);
        }
        break;
      case "owner-absent":
        b.add(
          "owner-absent",
          "drawn — its only owner is not in the snapshot, and folding " +
            "would delete it from the picture",
          row
        );
        break;
      case "released-by-rule":
        b.add("released", "drawn — release is applied after absorb and wins for its kind", row);
        break;
      case "released-by-node":
        b.add(
          "released-by-node",
          "drawn — a per-node override flips it out of its kind's fold",
          row
        );
        break;
      case "coalesced":
        // Named individually like the hub lines, and for the same reason: a
        // rollup is ONE node standing for several, so "which node, and by
        // what axis" is the actionable fact. The axis is the knob.
        b.add(
          `coalesced:${row.reason.axis}`,
          `drawn — its kind is rolled up by ${row.reason.axis}, so it is a ` +
            `node by construction and its edges re-point onto the rollup ` +
            `rather than folding into chips`,
          row
        );
        break;
      case "not-absorbed":
        b.add(
          row.degree === 0 ? "loose-alone" : "loose",
          row.degree === 0
            ? "drawn, and alone — its kind is not absorbed, and the " +
                "snapshot holds no edge for it either"
            : "drawn — its kind is not in the absorb list in force",
          row
        );
        break;
    }
  }
  return b.entries().map(([key, g]) => ({
    key: `node:${key}`,
    effect: g.rows[0].dock.docked ? ("folded" as const) : ("drawn" as const),
    unit: "node" as const,
    n: g.rows.length,
    say: g.say,
    instances: g.rows.map(x => x.node.id),
  }));
}

/** Edge consequences. The pane's headline, because an edge leaving the
 *  picture is what a reader actually notices. */
function edgeLines(r: StopReport): Consequence[] {
  const byId = new Map(r.nodes.map(x => [x.node.id, x]));
  const b = new Bucket<EdgeRow>();
  for (const row of r.edges) {
    switch (row.reason.why) {
      case "folded-everywhere": {
        const sat = row.ends!.sat;
        const node = byId.get(sat);
        const owners = node?.owners.length;
        b.add(
          `fold-all:${sat}`,
          owners === undefined
            ? `${sat} is a chip on every owner it has`
            : `${sat} is a chip on all ${owners} owners (hubAt ${hubAtOf(node)})`,
          row
        );
        break;
      }
      case "folded-into-owner":
        b.add(
          "fold-one",
          "its satellite is now a chip on its owner's card, which says " + "the same thing",
          row
        );
        break;
      case "folded-elsewhere":
        // Not reachable under today's `resolveDocking` — a satellite docks
        // to a single owner only when it HAS one, and a multi-owner one
        // docks to null. Covered rather than asserted away; if a line ever
        // appears here, the rule changed.
        b.add(
          "fold-elsewhere",
          "drawn — its satellite folded into a different owner's card, so " +
            "this edge now points at a node that is not there",
          row
        );
        break;
      case "satellite-loose":
        b.add(
          "loose",
          "drawn — its satellite stands alone, so this edge is what " + "carries the relationship",
          row
        );
        break;
      case "not-ownership":
        b.add("not-ownership", "drawn — not an ownership edge, so docking has no opinion", row);
        break;
    }
  }
  return b.entries().map(([key, g]) => ({
    key: `edge:${key}`,
    effect: g.rows[0].drawn ? ("drawn" as const) : ("folded" as const),
    unit: "edge" as const,
    n: g.rows.length,
    say: g.say,
    instances: g.rows.map(x => `${x.edge.src} → ${x.edge.dst} (${x.edge.kind})`),
  }));
}

/** Folded first and biggest first: the reader is looking for what took their
 *  picture away, and the thing that took the most of it is the answer.
 *
 *  Ties break on the KEY, which makes the order a function of the causes and
 *  not of the order the edges happen to sit in. Without it the order falls
 *  back to insertion order, which is the edge array's order — stable for one
 *  graph, so this is invisible until a re-ingest reorders the edges and two
 *  equal-sized causes swap places for no reason the reader can see. */
const order = (a: Consequence, b: Consequence) =>
  Number(a.effect === "drawn") - Number(b.effect === "drawn") ||
  b.n - a.n ||
  a.key.localeCompare(b.key);

/** Every consequence of one stop's configuration, edges then nodes.
 *
 *  Edges lead because an edge leaving the picture is the thing a reader
 *  notices; a node that folded is still on screen as a chip. */
export function consequencesOf(r: StopReport): Consequence[] {
  return [...edgeLines(r).sort(order), ...nodeLines(r).sort(order)];
}

/** Why a matched node did not fold, in the graph's own vocabulary.
 *
 *  One sentence per `NodeReason`, and it must stay one sentence per reason:
 *  the line it goes into already carries the counts, so this says only the
 *  CAUSE. `null` is unreachable from `absorbSilence` below, which calls this
 *  only for a kind with something unfolded, and is covered rather than
 *  asserted away. */
function whyUnfolded(e: KindEffect): string {
  switch (e.why) {
    case "coalesced":
      // The composition case, said plainly: both ops are set for this kind
      // and coalesce is the one that decided. Without this line the operator
      // sees absorb ticked, nothing folded, and a rollup on screen, with
      // nothing connecting the three.
      return (
        `its kind is rolled up by ${e.sample?.ops.coalesce?.[e.kind]} — ` +
        `coalesce wins over absorb for the same kind, so the edges re-point ` +
        `onto the rollup instead of folding`
      );
    case "no-owner":
      return e.sample && e.sample.degree === 0
        ? "the snapshot holds no edge of any kind for it, so there is no " + "card to fold into"
        : "no ownership edge names an owner for it";
    case "owner-absent":
      return (
        "its only owner is not in the snapshot, and folding would " + "delete it from the picture"
      );
    case "shared-below-hub":
      return (
        `shared by ${e.sample?.owners.length ?? 0} owners, below hubAt ` +
        `${hubAtOf(e.sample ?? undefined)} — folding into one would erase ` +
        `the others`
      );
    case "released-by-rule":
      return "release is set for this kind too, and release is applied last";
    case "released-by-node":
      return "a per-node override flips it out of its kind's fold";
    case "not-absorbed":
      // Unreachable: `kindEffects` counts a node only when its own ops name
      // the kind as absorbed, which is the condition `not-absorbed` denies.
      return "its kind is not in the absorb list in force";
    default:
      return "it is drawn";
  }
}

/** The defect this exists for: an op that MATCHED nodes and folded none of
 *  them, said out loud.
 *
 *  Loud rather than behind the "show what is drawn" disclosure, because the
 *  reader has just ticked a box and is looking for what it did. The old pane
 *  put the explanation in that disclosure and led with "nothing is hidden
 *  here — every node and edge is drawn", which is true, is not an answer,
 *  and is what made a correct behaviour look broken.
 *
 *  Only the TOTALLY silent case gets a line. A kind that folded some of its
 *  nodes and not others has visibly done something, and the per-cause lines
 *  below already account for the remainder; a line for every partial fold
 *  would be six lines of noise on a stop where everything is working. */
function absorbSilence(r: StopReport): Alert[] {
  // No `matched > 0` conjunct: `kindEffects` creates an entry only when a
  // row's own ops named its kind, so every effect it returns has matched at
  // least one node. The conjunct was here and was dead — no mutation of it
  // could be told from the original, which is the signature of a condition
  // that is already guaranteed elsewhere.
  return kindEffects(r)
    .filter(e => e.folded === 0)
    .map(e => ({
      key: `absorb-silent:${e.kind}`,
      level: "warn" as const,
      say: `${e.kind}: ${e.matched} matched, 0 folded — ${whyUnfolded(e)}.`,
    }));
}

/** What the absorb list reached, per kind, counted. Always shown, so a
 *  PARTIAL fold is legible too: "3 matched, 2 folded" is the shape of a
 *  shared satellite holding its ground, and a reader who can see the two
 *  numbers does not have to open anything to know the rule fired. Null when
 *  the list in force matched no node of any kind here — a different fact,
 *  and `opsReachNothing` is the alert for it. */
export function absorbTotals(r: StopReport): string | null {
  const effects = kindEffects(r);
  if (!effects.length) return null;
  return "absorb matched · " + effects.map(e => `${e.kind} ${e.matched}→${e.folded}`).join(" · ");
}

/** Conditions that are not consequences: the configuration cannot be the
 *  fix, or it is not reaching anything, or the attribution disagrees with
 *  the verdict. Every one of these was a line on `/stops` worth keeping. */
export function alertsOf(r: StopReport): Alert[] {
  const out: Alert[] = [...absorbSilence(r)];
  const t = tally(r);

  if (t.disagreements > 0) {
    // The cross-check, and the loudest thing here by design: `reasonFor`
    // mirrors `resolveDocking`'s branch order, and when the two part company
    // the VERDICT is the truth and the explanation is wrong. A pane that
    // quietly showed a wrong reason would be worse than no pane.
    out.push({
      key: "disagrees",
      level: "warn",
      say:
        `${t.disagreements} node(s) where this explanation and ` +
        `resolveDocking's verdict disagree. The verdict is the truth — fix ` +
        `lib/stopInspect.ts, do not retune the stop.`,
    });
  }
  if (!r.stop.aside && t.nodes > 1 && t.inside === 0) {
    out.push({
      key: "no-edges-at-all",
      level: "warn",
      say:
        "No edge in the snapshot joins any two of these nodes. Nothing " +
        "was folded away and nothing is out of scope — the relationships " +
        "this card describes are not in the data, so the stop can only " +
        "draw loose dots. absorb and hubAt cannot fix it; the ingest or " +
        "the copy has to.",
    });
  }
  if (t.isolated > 0) {
    out.push({
      key: "isolated",
      level: "note",
      say:
        `${t.isolated} of ${t.nodes} node(s) here carry no edge of any ` +
        `kind. An absorbed kind among them stays drawn because there is no ` +
        `owner's card to fold into — which reads as the fold failing and is ` +
        `a missing edge.`,
    });
  }
  if (r.opsReachNothing) {
    out.push({
      key: "ops-reach-nothing",
      level: "warn",
      say:
        "This stop declares ops and not one node is in their scope, so " +
        'they change nothing. An at:"all" stop seeds no subtree; without ' +
        'scope:"all" its ops have nowhere to land.',
    });
  }
  if (r.dangling.length > 0) {
    out.push({
      key: "dangling",
      level: "warn",
      say:
        `${r.dangling.length} id(s) reached by an edge from here carry ` +
        `no node in the snapshot — neither docked nor out of scope, simply ` +
        `absent: ${r.dangling.join(", ")}`,
    });
  }
  return out;
}

/** The scannable summary line. Kept from `/stops`'s overview table, which
 *  WAS the deliverable there: eleven rows in which one reads "0 edges
 *  present" says what eleven paragraphs of prose did not. */
export function headlineOf(r: StopReport): string {
  const t = tally(r);
  if (r.stop.aside) return "no target in the topology · nothing to resolve";
  return (
    `${t.nodes} node(s) in frame — ${t.drawn} drawn, ${t.docked} folded · ` +
    `${t.inside} edge(s) between them, ${t.insideDrawn} drawn · ` +
    `${t.crossing} leaving, ${t.crossingDrawn} drawn`
  );
}
