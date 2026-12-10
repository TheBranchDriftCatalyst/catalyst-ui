import { useMemo } from "react";
import type { CompiledStop } from "./tourModel";
import type { GraphNode } from "./graphModel";
type NodeKind = GraphNode["kind"];
import {
  DEFAULT_HUB_AT,
  availableAxes,
  subtreeOf,
  detectOwnership,
  type Axis,
  type GraphOps,
} from "./graphOps";
import { edgeKindsIn, groupAxesIn, kindsIn, maxOwnerCount, opsToDsl } from "./stopInspect";

/* ═══════════════════════════════════════════════════════════════════════════
   PER-STOP OPS — what this stop does to the GRAPH, editable under the camera
   ═══════════════════════════════════════════════════════════════════════════

   Step 4 of docs/CONFIGURATOR.md. The controls themselves are carried over
   from `/stops`, which is being removed — the panel was the half of that
   surface that worked. What did not work was the tables beside it: at 346
   nodes one repo with 114 owners produced 114 rows printing the identical
   sentence. The consequences pane answers that question by cause instead.

   ── the one thing these controls must not get wrong ───────────────────────
   EVERY FIELD HAS AN INHERIT/SET TOGGLE, and that is not decoration. A stop
   declares only what differs from `TOUR.ops` and inherits the rest. A panel
   that always SET every field would emit an export pinning fields the stop
   never meant to own, freezing them against a later change to the baseline —
   which is the mechanism by which an "inherit" quietly becomes a divergence.
   Inherit is the default and it is visible.

   AN EMPTY LIST IS A SETTING. `absorb: []` means "absorb nothing here";
   absent means "inherit". `effectiveFor` folds with `stop.absorb ??
   base.absorb`, so the two are different pictures. An earlier export dropped
   empty arrays as if they were absences, and a stop tuned to `absorb: []`
   pasted back as the baseline and silently re-folded everything.

   Nothing here is written down about the data. Kinds and the hubAt range are
   derived from the snapshot, because the ingest's scrubbing is configurable
   and both are about to change.
   ═══════════════════════════════════════════════════════════════════════ */

/** ONE AXIS PER KIND, NOT TWO LISTS.
 *
 *  `absorb` and `release` are two fields in the DSL and they must stay two:
 *  `release` exists so a STOP can subtract from the baseline's absorb list
 *  without restating it, which is inheritance over a parent and is what
 *  `TOUR.stops`'s gitops stop uses. `resolveDocking` applies release last and
 *  it wins.
 *
 *  What was wrong was the CONTROL. Rendering them as two co-equal checkbox
 *  lists over the same kinds made "Database in both" selectable — a state
 *  that looks contradictory, resolves silently to "released", and explains
 *  nothing. That is the same defect as a fold that matches and says nothing:
 *  a control that accepts an input and does something other than what it
 *  appears to say.
 *
 *  Per kind this is one tri-state, so it looks like one. Three mutually
 *  exclusive buttons emitting the same two arrays the DSL already takes, and
 *  the export is unchanged. Upstream reached the same shape from the other
 *  direction: one `absorbDb`/`absorbRepo`/`absorbVol`/`absorbZone` boolean
 *  per kind, never two lists. */
type Fold = "inherit" | "absorb" | "release";

const FOLD_STATES: Fold[] = ["inherit", "absorb", "release"];

/** What one kind's tri-state currently reads as.
 *
 *  `release` is checked FIRST, mirroring `resolveDocking`: a kind in both
 *  lists IS released, so that is what the control must show. Reading absorb
 *  first would display "absorb" for a state that resolves to the opposite —
 *  the misrepresentation this control exists to remove. */
const foldOf = (ops: GraphOps, kind: NodeKind): Fold =>
  (ops.release ?? []).includes(kind)
    ? "release"
    : (ops.absorb ?? []).includes(kind)
      ? "absorb"
      : "inherit";

/** The two arrays a tri-state click produces.
 *
 *  Both fields are written together and seeded from the BASELINE when they
 *  are not yet set, so the first click never changes anything other than the
 *  one kind it names. Without the seed, setting `absorb` for one kind would
 *  replace the baseline's whole list with a one-element one and silently
 *  release every other kind. */
function withFold(cur: GraphOps, base: GraphOps, kind: NodeKind, next: Fold): GraphOps {
  const absorb = [...(cur.absorb ?? base.absorb ?? [])].filter(k => k !== kind);
  const release = [...(cur.release ?? base.release ?? [])].filter(k => k !== kind);
  if (next === "absorb") absorb.push(kind);
  if (next === "release") release.push(kind);
  return { ...cur, absorb, release };
}

/** `duplicate` stays its own list: it is a MODIFIER on an absorbed kind
 *  ("fold into every owner at once regardless of degree"), not a third fold
 *  state, and it is meaningless for a kind that is not folding. The editor
 *  below therefore offers it only where it can do something. */
const LIST_FIELDS = ["duplicate"] as const;

export interface OpsEditorProps {
  stop: CompiledStop;
  graph: import("./stopInspect").Graph;
  base: GraphOps;
  /** The ops in force for this stop — the override if there is one, else
   *  what the stop authored. */
  ops: GraphOps | undefined;
  /** True when the overlay is holding an override for this stop, whatever
   *  its value. Distinct from `ops !== undefined`: an override OF undefined
   *  is a real edit, meaning "this stop declares nothing". */
  overridden: boolean;
  onOps: (next: GraphOps | undefined) => void;
  onRevert: () => void;
}

export function OpsEditor({
  stop,
  graph: cluster,
  base: tourOps,
  ops,
  overridden,
  onOps,
  onRevert,
}: OpsEditorProps) {
  const kinds = useMemo(() => kindsIn(cluster.nodes), [cluster.nodes]);
  // The slider must always reach past the biggest hub in the data, and the
  // biggest hub is a fact about the snapshot rather than a number to pick.
  const hubMax = useMemo(() => Math.max(DEFAULT_HUB_AT, maxOwnerCount(cluster) + 1), [cluster]);
  // Axes DISCOVERED per kind, never a written list: a field the collector
  // starts emitting becomes an option here with no edit. Memoised on the
  // module-level snapshot, which does not change within a session.
  const axesByKind = useMemo(
    () => new Map(kinds.map(k => [k, availableAxes(k, cluster.nodes)])),
    [kinds, cluster.nodes]
  );
  // Clustering axes are discovered over the WHOLE node set rather than per
  // kind: a cluster holds every kind at once, so the axis has to be one
  // every node can answer.
  const groupAxes = useMemo(() => groupAxesIn(cluster.nodes), [cluster.nodes]);
  // Edge kinds PRESENT, not the declared union — see `edgeKindsIn`.
  const edgeKinds = useMemo(() => edgeKindsIn(cluster.edges), [cluster.edges]);
  /** Which nodes the per-node controls offer.
   *
   *  THE STOP'S OWN SUBTREE, not all 346. Per-node ops are for the thing on
   *  screen — that is the whole argument for the configurator being an
   *  overlay rather than a page beside the render — and a picker holding
   *  every node in the cluster makes the one you are looking at the hardest
   *  to find. An "all" stop seeds no subtree, so it falls back to the field,
   *  which is also what it is about. */
  const pickable = useMemo(() => {
    const sub = stop.scopeSeeds.length
      ? [
          ...subtreeOf(
            stop.scopeSeeds,
            cluster.edges,
            detectOwnership(cluster.edges, cluster.nodes)
          ),
        ]
      : Object.keys(cluster.nodes);
    return sub.filter(id => cluster.nodes[id]).sort();
  }, [stop, cluster]);

  if (stop.aside) {
    return (
      <section style={box} aria-label="Stop graph ops">
        <p style={{ margin: 0 }}>
          <span style={lbl}>ops</span>
        </p>
        <p style={note}>
          An aside has no target in the topology, so it seeds no subtree and there is no graph state
          to tune. That is the point of the target existing, not a gap in this panel.
        </p>
      </section>
    );
  }

  const cur: GraphOps = ops ?? {};
  const put = (patch: GraphOps) => onOps({ ...cur, ...patch });
  const drop = (field: keyof GraphOps) => {
    const next = { ...cur };
    delete next[field];
    // An ops object with nothing in it is not the same as no ops object: the
    // export emits `ops: {}` for the former and nothing for the latter, and
    // both read back as the baseline. Collapsing to undefined keeps the two
    // from drifting apart.
    onOps(Object.keys(next).length ? next : undefined);
  };
  const dsl = opsToDsl(cur);

  return (
    <section style={box} aria-label="Stop graph ops">
      <p style={{ margin: 0 }}>
        <span style={{ ...lbl, display: "inline-block" }}>ops</span>
        {overridden ? (
          <b style={{ color: "#6ee7a8" }}>edited</b>
        ) : (
          <span style={{ opacity: 0.7 }}>as authored</span>
        )}
        {" · "}
        <span style={{ opacity: 0.7 }}>scope {cur.scope ?? "subtree"}</span>
      </p>

      {/* ── one row per kind: the two graph operations, side by side ──────
          absorb/release and coalesce are INDEPENDENT and compose, which is
          upstream's design and is why they are two columns rather than one
          control with five states. The one place they interact is stated in
          the note under the table and enforced in `resolveDocking`. */}
      <table
        style={{ width: "100%", borderCollapse: "collapse", marginTop: ".4rem", fontSize: "10px" }}
      >
        <thead>
          <tr style={{ opacity: 0.55 }}>
            <th style={hcell}>kind</th>
            <th style={hcell}>fold</th>
            <th style={hcell}>roll up by</th>
          </tr>
        </thead>
        <tbody>
          {kinds.map(k => (
            <KindRow
              key={k}
              kind={k}
              cur={cur}
              base={tourOps}
              axes={axesByKind.get(k) ?? []}
              onFold={next => onOps(withFold(cur, tourOps, k, next))}
              onAxis={axis => onOps(withAxis(cur, k, axis))}
            />
          ))}
        </tbody>
      </table>
      <p style={{ ...note, marginLeft: 0 }}>
        <b>fold</b> is absorb/release — one axis per kind, because a kind in both lists resolves to
        released and showing it as both said otherwise.
        <b> roll up by</b> is coalesce: every node sharing that field's value becomes one ×N node.
        Both can be on; for the SAME kind coalesce wins, because a rollup's edges have to re-point
        onto it rather than fold into chips. Coalesce is field-wide and ignores <code>scope</code>.
      </p>

      {LIST_FIELDS.map(field => (
        <div key={field} style={{ marginTop: ".3rem" }}>
          <Override
            on={cur[field] !== undefined}
            label={field}
            // Inheriting means ABSENT. Switching to SET starts from whatever
            // is in force, so the first click never changes the picture —
            // and the operator can then see what they are changing FROM.
            onOn={() => put({ [field]: [...(tourOps[field] ?? [])] } as GraphOps)}
            onOff={() => drop(field)}
            inherited={fmtList(tourOps[field])}
          />
          {cur[field] !== undefined && (
            <div
              style={{ display: "flex", flexWrap: "wrap", gap: ".1rem .5rem", marginLeft: "7.6em" }}
            >
              {/* Offered only for kinds that are actually folding. A
                  `duplicate` on a kind that is not absorbed does nothing —
                  `resolveDocking` reads it inside the absorbed branch — and a
                  control that can be set with no effect is the same defect as
                  two lists expressing one state. */}
              {kinds
                .filter(
                  k =>
                    foldOf(cur, k) === "absorb" ||
                    (foldOf(cur, k) === "inherit" &&
                      (tourOps.absorb ?? []).includes(k) &&
                      !(tourOps.release ?? []).includes(k))
                )
                .map(k => (
                  <label key={k} style={{ cursor: "pointer", whiteSpace: "nowrap" }}>
                    <input
                      type="checkbox"
                      checked={(cur[field] as NodeKind[]).includes(k)}
                      onChange={() => {
                        const list = cur[field] as NodeKind[];
                        put({
                          [field]: list.includes(k) ? list.filter(x => x !== k) : [...list, k],
                        } as GraphOps);
                      }}
                    />{" "}
                    {k}
                  </label>
                ))}
              {!kinds.some(k => foldOf(cur, k) === "absorb") && (
                <span style={{ opacity: 0.6 }}>no kind is folding here</span>
              )}
            </div>
          )}
        </div>
      ))}

      {/* ── the clustering dimension ──────────────────────────────────────
          Upstream's `group by` segmented control, which offers two values.
          Generalised to any discovered axis rather than a written pair,
          because the discovery already exists and a list of two is the thing
          that stops being true when the collector adds a field. */}
      <div style={{ marginTop: ".3rem" }}>
        <Override
          on={cur.groupBy !== undefined}
          label="group by"
          onOn={() => put({ groupBy: tourOps.groupBy ?? groupAxes[0]?.field ?? "group" })}
          onOff={() => drop("groupBy")}
          inherited={tourOps.groupBy ?? "the ingest's own group"}
        />
        {cur.groupBy !== undefined && (
          <select
            value={cur.groupBy}
            onChange={e => put({ groupBy: e.target.value })}
            style={{
              marginLeft: "7.6em",
              background: "transparent",
              color: "inherit",
              border: "1px solid currentColor",
              borderRadius: 2,
              font: "inherit",
            }}
          >
            {groupAxes.map(a => (
              <option key={a.field} value={a.field} style={{ color: "#000" }}>
                {a.field} ({a.count})
              </option>
            ))}
          </select>
        )}
      </div>

      {/* ── edge-kind visibility ───────────────────────────────────────────
          A TICK HIDES, which is why the label says so. The field is
          `hideEdgeKinds`, and a control reading "deployed-from ☑" with the
          edges gone would be the inverted-checkbox version of the defect
          this panel is being fixed for. Built from the kinds PRESENT, so
          every toggle can change the picture. */}
      <div style={{ marginTop: ".3rem" }}>
        <Override
          on={cur.hideEdgeKinds !== undefined}
          label="hide edges"
          onOn={() => put({ hideEdgeKinds: [...(tourOps.hideEdgeKinds ?? [])] })}
          onOff={() => drop("hideEdgeKinds")}
          inherited={
            tourOps.hideEdgeKinds?.length
              ? tourOps.hideEdgeKinds.join(", ")
              : "none — every kind drawn"
          }
        />
        {cur.hideEdgeKinds !== undefined && (
          <div
            style={{ display: "flex", flexWrap: "wrap", gap: ".1rem .5rem", marginLeft: "7.6em" }}
          >
            {edgeKinds.map(k => (
              <label key={k} style={{ cursor: "pointer", whiteSpace: "nowrap" }}>
                <input
                  type="checkbox"
                  checked={cur.hideEdgeKinds!.includes(k)}
                  onChange={() => {
                    const list = cur.hideEdgeKinds!;
                    put({
                      hideEdgeKinds: list.includes(k) ? list.filter(x => x !== k) : [...list, k],
                    });
                  }}
                />{" "}
                {k}
              </label>
            ))}
          </div>
        )}
      </div>

      {/* ── hidden nodes, and show all ─────────────────────────────────────
          Upstream's `hidden` readout with its count and its "show all".
          There is no node PICKER here and that is deliberate: picking one of
          346 ids out of a dropdown is not a usable control, and the place a
          node gets hidden is the node itself, on the canvas. What the panel
          owns is the count and the way back — the two halves a hide needs in
          order not to look like an ingest that dropped something. */}
      <div style={{ marginTop: ".3rem" }}>
        <Override
          on={cur.hide !== undefined}
          label="hidden"
          onOn={() => put({ hide: [...(tourOps.hide ?? [])] })}
          onOff={() => drop("hide")}
          inherited={tourOps.hide?.length ? `${tourOps.hide.length} node(s)` : "none"}
        />
        {cur.hide !== undefined && (
          <div style={{ marginLeft: "7.6em" }}>
            <NodePicker
              nodes={pickable}
              chosen={cur.hide}
              label="hide a node"
              onPick={id => put({ hide: [...cur.hide!, id] })}
            />
            <span>{cur.hide.length} node(s) hidden</span>
            {cur.hide.length > 0 && (
              <>
                {" "}
                <button type="button" style={btn} onClick={() => put({ hide: [] })}>
                  show all
                </button>
                <ul
                  style={{
                    margin: ".2rem 0 0",
                    padding: 0,
                    listStyle: "none",
                    maxHeight: "6rem",
                    overflowY: "auto",
                    opacity: 0.7,
                  }}
                >
                  {cur.hide.map(id => (
                    <li key={id} style={{ wordBreak: "break-all" }}>
                      <button
                        type="button"
                        style={{ ...btn, marginTop: 0 }}
                        title="show this one"
                        onClick={() =>
                          put({
                            hide: cur.hide!.filter(x => x !== id),
                          })
                        }
                      >
                        ×
                      </button>{" "}
                      {id}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      {/* ── per-node fold overrides ────────────────────────────────────────
          Upstream's `absorbXor*` sets. A FLIP rather than a force-absorb /
          force-release pair, so it survives the kind's own toggle moving
          underneath it — see `GraphOps.absorbXor`. Same shape as `hidden`:
          the count and the way back live here, the act of flipping one lives
          on the node. */}
      <div style={{ marginTop: ".3rem" }}>
        <Override
          on={cur.absorbXor !== undefined}
          label="node flips"
          onOn={() => put({ absorbXor: [...(tourOps.absorbXor ?? [])] })}
          onOff={() => drop("absorbXor")}
          inherited={tourOps.absorbXor?.length ? `${tourOps.absorbXor.length} node(s)` : "none"}
        />
        {cur.absorbXor !== undefined && (
          <div style={{ marginLeft: "7.6em" }}>
            <NodePicker
              nodes={pickable}
              chosen={cur.absorbXor}
              label="flip a node"
              onPick={id => put({ absorbXor: [...cur.absorbXor!, id] })}
            />
            <span>{cur.absorbXor.length} node(s) flipped</span>
            {cur.absorbXor.length > 0 && (
              <>
                {" "}
                <button type="button" style={btn} onClick={() => put({ absorbXor: [] })}>
                  clear all
                </button>
                <ul
                  style={{
                    margin: ".2rem 0 0",
                    padding: 0,
                    listStyle: "none",
                    maxHeight: "6rem",
                    overflowY: "auto",
                    opacity: 0.7,
                  }}
                >
                  {cur.absorbXor.map(id => (
                    <li key={id} style={{ wordBreak: "break-all" }}>
                      <button
                        type="button"
                        style={{ ...btn, marginTop: 0 }}
                        title="take this one back to its kind's verdict"
                        onClick={() =>
                          put({
                            absorbXor: cur.absorbXor!.filter(x => x !== id),
                          })
                        }
                      >
                        ×
                      </button>{" "}
                      {id}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>

      <div style={{ marginTop: ".3rem" }}>
        <Override
          on={cur.hubAt !== undefined}
          label="hubAt"
          onOn={() => put({ hubAt: tourOps.hubAt ?? DEFAULT_HUB_AT })}
          onOff={() => drop("hubAt")}
          inherited={String(tourOps.hubAt ?? DEFAULT_HUB_AT)}
        />
        {cur.hubAt !== undefined && (
          <label style={{ ...row, marginLeft: "7.6em" }}>
            <input
              type="range"
              min={2}
              max={hubMax}
              value={cur.hubAt}
              onChange={e => put({ hubAt: Number(e.target.value) })}
              style={{ flex: 1 }}
            />
            <span style={{ width: "4.2em", textAlign: "right" }}>
              {cur.hubAt} / {hubMax}
            </span>
          </label>
        )}
      </div>

      <div style={{ marginTop: ".3rem" }}>
        <Override
          on={cur.scope !== undefined}
          label="scope"
          onOn={() => put({ scope: "all" })}
          onOff={() => drop("scope")}
          inherited="subtree"
        />
        {cur.scope !== undefined && (
          <select
            value={cur.scope}
            onChange={e => put({ scope: e.target.value as GraphOps["scope"] })}
            style={{
              marginLeft: "7.6em",
              background: "transparent",
              color: "inherit",
              border: "1px solid currentColor",
              borderRadius: 2,
              font: "inherit",
            }}
          >
            <option value="subtree" style={{ color: "#000" }}>
              subtree
            </option>
            <option value="all" style={{ color: "#000" }}>
              all
            </option>
          </select>
        )}
      </div>

      {/* What this stop would read as in `planTour.ts`. The full-config
          export is the thing to paste; this line is here because the single
          stop you are tuning is usually the only thing you want to look at,
          and reading it beside the controls is how a mistake in the
          inherit/set state gets noticed before it is pasted. */}
      <p style={{ ...note, marginLeft: 0, fontSize: "10px" }}>
        {dsl ?? "no ops — inherits the baseline unchanged"}
      </p>

      {overridden && (
        <button type="button" onClick={onRevert} style={btn}>
          revert this stop to authored
        </button>
      )}
    </section>
  );
}

/** The coalesce map with one kind's axis set or cleared.
 *
 *  Clearing the LAST entry removes the whole field rather than leaving `{}`.
 *  Those are different settings — `{}` means "roll up nothing here" and
 *  absent means "inherit the baseline" — and leaving an emptied map behind
 *  would pin a stop against a later change to `TOUR.ops`, which is the
 *  mechanism by which an inherit quietly becomes a divergence. Setting an
 *  axis when there was no map creates one holding just that kind: the
 *  baseline declares none today, and seeding from a baseline that has one
 *  would be `withFold`'s job to mirror if it ever does. */
function withAxis(cur: GraphOps, kind: NodeKind, axis: string): GraphOps {
  const next = { ...(cur.coalesce ?? {}) };
  if (axis) next[kind] = axis;
  else delete next[kind];
  const out = { ...cur };
  if (Object.keys(next).length) out.coalesce = next;
  else delete out.coalesce;
  return out;
}

/** Pick one node id out of the stop's subtree, for the per-node ops.
 *
 *  A SELECT OF REAL IDS, not a text field. A typed id that the snapshot does
 *  not hold would be accepted, stored, exported and do nothing — the exact
 *  defect the rest of this work is removing — and validating it after the
 *  fact is a worse answer than not offering the mistake.
 *
 *  Ids already chosen are omitted rather than disabled: picking one twice is
 *  not a state this list can express, so it should not appear to.
 *
 *  The value resets to "" on every pick, because this is an ACTION and not a
 *  setting. Leaving the last pick selected would read as "this control holds
 *  that node", which is what the list below it says instead. */
function NodePicker({
  nodes,
  chosen,
  label,
  onPick,
}: {
  nodes: readonly string[];
  chosen: readonly string[];
  label: string;
  onPick: (id: string) => void;
}) {
  const left = nodes.filter(id => !chosen.includes(id));
  if (!left.length) {
    return <p style={{ ...note, marginLeft: 0 }}>every node here is listed</p>;
  }
  return (
    <select
      value=""
      onChange={e => {
        if (e.target.value) onPick(e.target.value);
      }}
      style={{
        background: "transparent",
        color: "inherit",
        border: "1px solid currentColor",
        borderRadius: 2,
        font: "inherit",
        maxWidth: "100%",
      }}
    >
      <option value="" style={{ color: "#000" }}>
        {label}…
      </option>
      {left.map(id => (
        <option key={id} value={id} style={{ color: "#000" }}>
          {id}
        </option>
      ))}
    </select>
  );
}

/** One kind, its fold tri-state and its coalesce axis. */
function KindRow({
  kind,
  cur,
  base,
  axes,
  onFold,
  onAxis,
}: {
  kind: NodeKind;
  cur: GraphOps;
  base: GraphOps;
  axes: Axis[];
  onFold: (next: Fold) => void;
  onAxis: (axis: string) => void;
}) {
  const state = foldOf(cur, kind);
  // What INHERIT resolves to, stated rather than left blank. "inherit" on its
  // own is the state an operator cannot read: it looks identical whether the
  // baseline folds this kind or leaves it alone.
  const inherited = foldOf(base, kind) === "absorb" ? "absorbed" : "drawn";
  const axis = cur.coalesce?.[kind] ?? "";
  return (
    <tr>
      <td style={cell}>{kind}</td>
      <td style={cell}>
        <span style={{ display: "inline-flex", gap: ".15rem" }}>
          {FOLD_STATES.map(s => (
            <button
              key={s}
              type="button"
              onClick={() => onFold(s)}
              title={
                s === "inherit"
                  ? `take the baseline's answer — currently ${inherited}`
                  : s === "absorb"
                    ? "fold this kind into its owner's card as a chip"
                    : "force this kind to stand alone, overriding absorb"
              }
              style={{
                ...seg,
                opacity: state === s ? 1 : 0.45,
                borderColor: state === s ? "#6ee7a8" : "currentColor",
              }}
            >
              {s === "inherit" ? `inherit (${inherited})` : s}
            </button>
          ))}
        </span>
      </td>
      <td style={cell}>
        {axes.length === 0 ? (
          // Not a disabled control with no explanation: a kind with fewer
          // than two nodes has nothing to merge, and saying so is the
          // difference between "unavailable" and "broken".
          <span style={{ opacity: 0.5 }}>one node — nothing to merge</span>
        ) : (
          <select
            value={axis}
            onChange={e => onAxis(e.target.value)}
            style={{
              background: "transparent",
              color: "inherit",
              border: "1px solid currentColor",
              borderRadius: 2,
              font: "inherit",
              maxWidth: "11em",
            }}
          >
            <option value="" style={{ color: "#000" }}>
              expanded
            </option>
            {axes.map(a => (
              <option key={a.field} value={a.field} style={{ color: "#000" }}>
                {a.field} ({a.count})
              </option>
            ))}
          </select>
        )}
      </td>
    </tr>
  );
}

const fmtList = (v: readonly NodeKind[] | undefined) => (v && v.length ? v.join(", ") : "none");

/** The inherit/set toggle, and the value being inherited stated beside it.
 *  Saying what inherit MEANS is the whole point: "absorb: inherits Repo,
 *  Volume, Cloud, Zone" and "absorb: set to []" look nothing alike, where
 *  an unlabelled unchecked box and an empty list look identical. */
function Override({
  on,
  label,
  inherited,
  onOn,
  onOff,
}: {
  on: boolean;
  label: string;
  inherited: string;
  onOn: () => void;
  onOff: () => void;
}) {
  return (
    <label style={{ ...row, cursor: "pointer" }}>
      <span style={lbl}>{label}</span>
      <input type="checkbox" checked={on} onChange={() => (on ? onOff() : onOn())} />
      <span style={{ opacity: 0.6, fontSize: "10px" }}>
        {on ? "set by this stop" : `inherits ${inherited}`}
      </span>
    </label>
  );
}

const box: React.CSSProperties = {
  margin: ".5rem 0",
  padding: ".4rem .5rem",
  borderRadius: 3,
  background: "rgba(255,255,255,0.04)",
  border: "1px solid #2a3340",
};
const row: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: ".4rem",
};
const lbl: React.CSSProperties = { width: "7.2em", opacity: 0.85 };
const note: React.CSSProperties = {
  margin: ".2rem 0 0",
  opacity: 0.55,
  fontSize: "10px",
  lineHeight: 1.4,
};
const btn: React.CSSProperties = {
  marginTop: ".4rem",
  background: "transparent",
  color: "inherit",
  border: "1px solid currentColor",
  borderRadius: 2,
  padding: ".15rem .4rem",
  cursor: "pointer",
  font: "inherit",
  fontSize: "10px",
};
const seg: React.CSSProperties = {
  background: "transparent",
  color: "inherit",
  border: "1px solid currentColor",
  borderRadius: 2,
  padding: "0 .25rem",
  cursor: "pointer",
  font: "inherit",
  fontSize: "10px",
  whiteSpace: "nowrap",
};
const cell: React.CSSProperties = {
  padding: ".1rem .3rem .1rem 0",
  verticalAlign: "middle",
  whiteSpace: "nowrap",
};
const hcell: React.CSSProperties = {
  ...cell,
  textAlign: "left",
  fontWeight: 500,
  borderBottom: "1px solid #2a3340",
};
