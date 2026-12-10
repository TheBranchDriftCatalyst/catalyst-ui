import { useMemo, useState } from "react";
import type { CompiledStop } from "./tourModel";
import type { GraphOps } from "./graphOps";
import { opsForStop, type StopOverrides } from "./stopOverrides";
import { inspectStop, tally, type Graph, type StopReport } from "./stopInspect";
import {
  absorbTotals,
  alertsOf,
  consequencesOf,
  headlineOf,
  type Consequence,
} from "./tourConsequences";

/* ═══════════════════════════════════════════════════════════════════════════
   CONSEQUENCES PANE — one line per reason, expandable to instances
   ═══════════════════════════════════════════════════════════════════════════

   The display half of `lib/tourConsequences.ts`. All the judgement is in
   that file, which is tested; this is the part that puts it on screen beside
   the graph it is describing.

   The one decision here is HOW MANY LINES TO SHOW AT ONCE. `/stops` showed
   all of them, which at 346 nodes was hundreds of rows, and a surface you
   have to scroll to read is a surface nobody reads twice. Folded causes lead
   and the drawn ones are behind a disclosure, because "what did this hide"
   is the question and "what survived" is the check.
   ═══════════════════════════════════════════════════════════════════════ */

export function Consequences({ report }: { report: StopReport }) {
  const lines = useMemo(() => consequencesOf(report), [report]);
  const alerts = useMemo(() => alertsOf(report), [report]);
  // What the absorb list REACHED, whether or not anything folded. The pane
  // used to be able to say "nothing is hidden here" to someone who had just
  // ticked absorb, with no way to tell a rule that matched nothing from one
  // that matched and declined.
  const matched = useMemo(() => absorbTotals(report), [report]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [showDrawn, setShowDrawn] = useState(false);

  if (report.stop.aside) {
    return (
      <section style={box} aria-label="Consequences">
        <p style={{ margin: 0 }}>
          <span style={lbl}>consequences</span>
        </p>
        <p style={note}>{headlineOf(report)}</p>
      </section>
    );
  }

  const folded = lines.filter(c => c.effect === "folded");
  const drawn = lines.filter(c => c.effect === "drawn");

  return (
    <section style={box} aria-label="Consequences">
      <p style={{ margin: 0 }}>
        <span style={lbl}>consequences</span>
      </p>
      <p style={note}>{headlineOf(report)}</p>
      {matched && <p style={note}>{matched}</p>}

      {alerts.map(a => (
        <p
          key={a.key}
          style={{
            ...note,
            marginLeft: 0,
            color: a.level === "warn" ? "#ffb627" : "#d6e0e9",
            borderLeft: "2px solid currentColor",
            paddingLeft: ".4rem",
          }}
        >
          {a.say}
        </p>
      ))}

      {folded.length === 0 && (
        // Hedged deliberately. This used to read "nothing is hidden here —
        // every node and edge is drawn", full stop, to a reader who had just
        // ticked a box expecting a change. The counts above and the alerts
        // between now carry the WHY; this line's job is only to say that the
        // frame is whole.
        <p style={note}>
          nothing is hidden here — every node and edge is drawn
          {matched ? "; the counts above say what absorb reached" : ""}.
        </p>
      )}
      {folded.map(c => (
        <Line
          key={c.key}
          c={c}
          open={!!open[c.key]}
          onToggle={() => setOpen(o => ({ ...o, [c.key]: !o[c.key] }))}
        />
      ))}

      {drawn.length > 0 && (
        <>
          <button type="button" style={btn} onClick={() => setShowDrawn(v => !v)}>
            {showDrawn ? "hide" : "show"} what is drawn ({drawn.length})
          </button>
          {showDrawn &&
            drawn.map(c => (
              <Line
                key={c.key}
                c={c}
                open={!!open[c.key]}
                onToggle={() => setOpen(o => ({ ...o, [c.key]: !o[c.key] }))}
              />
            ))}
        </>
      )}
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   ALL STOPS AT ONCE — the one thing `/stops` genuinely did better
   ═══════════════════════════════════════════════════════════════════════════

   `/stops` is removed, and its own header called this table the deliverable:
   eleven rows, and the broken one reads "0 edges present" from across the
   room. That is how the defence-in-depth stop was found shipping as four
   unconnected dots under a card describing four cooperating layers — not by
   opening any one stop, but by seeing one row that did not look like the
   others.

   The overlay shows ONE stop, which is right for tuning and useless for
   that. So the comparison comes with it, cut down to what fits in a 300px
   panel: five columns instead of thirteen, and the thirteenth — the
   explanation-versus-verdict disagreement — folded into the flag, since the
   only acceptable value is zero.

   Clicking a row drives the playhead to that stop, which `/stops` could not
   do: there, the row and the render were different surfaces.
   ═══════════════════════════════════════════════════════════════════════ */

export interface StopOverviewProps {
  stops: readonly CompiledStop[];
  overrides: StopOverrides;
  graph: Graph;
  base: GraphOps;
  /** Which stop the playhead is on, for the highlight. */
  current: number;
  onPick: (index: number) => void;
}

export function StopOverview({
  stops,
  overrides,
  graph,
  base,
  current,
  onPick,
}: StopOverviewProps) {
  const rows = useMemo(
    () =>
      stops.map(s => {
        const r = inspectStop(s, base, opsForStop(overrides, s), graph);
        const t = tally(r);
        return {
          s,
          t,
          // The sentence this table exists to make visible: nodes on screen, and
          // no relationship between them anywhere in the data.
          noEdges: !s.aside && t.nodes > 1 && t.inside === 0,
        };
      }),
    [stops, overrides, graph, base]
  );

  return (
    <section style={box} aria-label="All stops">
      <p style={{ margin: 0 }}>
        <span style={lbl}>all stops</span>
      </p>
      <table style={{ borderCollapse: "collapse", fontSize: "10px", width: "100%" }}>
        <thead>
          <tr style={{ opacity: 0.55 }}>
            {["#", "stop", "nodes", "drawn", "edges", ""].map((h, i) => (
              <th
                key={i}
                style={{
                  textAlign: i < 2 ? "left" : "right",
                  paddingRight: ".3rem",
                  fontWeight: 500,
                }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ s, t, noEdges }) => (
            <tr
              key={s.index}
              onClick={() => onPick(s.index)}
              title={
                s.aside
                  ? "an aside — no target in the topology"
                  : "click to drive the playhead here"
              }
              style={{
                cursor: "pointer",
                opacity: s.aside ? 0.5 : 1,
                outline: s.index === current ? "1px solid #6ee7a8" : undefined,
                background: noEdges ? "rgba(255,182,39,0.16)" : undefined,
              }}
            >
              <td style={cell}>{String(s.index).padStart(2, "0")}</td>
              <td
                style={{
                  ...cell,
                  maxWidth: "9em",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                <button
                  type="button"
                  aria-current={s.index === current ? "step" : undefined}
                  onClick={event => {
                    event.stopPropagation();
                    onPick(s.index);
                  }}
                  style={{
                    background: "transparent",
                    border: 0,
                    color: "inherit",
                    textAlign: "left",
                  }}
                >
                  {s.title ?? s.ns ?? s.at}
                </button>
              </td>
              <td style={num}>{s.aside ? "—" : t.nodes}</td>
              <td style={num}>{s.aside ? "—" : t.drawn}</td>
              <td style={{ ...num, color: noEdges ? "#ffb627" : undefined }}>
                {s.aside ? "—" : t.inside}
              </td>
              <td style={{ ...num, color: "#ffb627" }}>
                {t.disagreements ? "!=" : noEdges ? "!" : t.isolated ? "·" : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={note}>
        <strong>edges</strong> counts the edges with both ends inside that stop's frame. A stop with
        nodes and no edges is a stop whose relationships are not in the snapshot at all, which no
        amount of retuning will fix — it is flagged <span style={{ color: "#ffb627" }}>!</span>.{" "}
        <span style={{ color: "#ffb627" }}>·</span> marks a stop holding nodes with no edge of any
        kind; <span style={{ color: "#ffb627" }}>!=</span> means this view and{" "}
        <code>resolveDocking</code> disagree, and must read zero.
      </p>
    </section>
  );
}

/** One cause. The count leads, because the count is what a reader scans. */
function Line({ c, open, onToggle }: { c: Consequence; open: boolean; onToggle: () => void }) {
  return (
    <div style={{ marginTop: ".25rem" }}>
      <button type="button" onClick={onToggle} style={lineBtn}>
        <b
          style={{
            minWidth: "3.4em",
            display: "inline-block",
            textAlign: "right",
            color: "#ffb627",
          }}
        >
          {c.n}
        </b>{" "}
        {c.unit}
        {c.n === 1 ? "" : "s"} {c.effect} — {c.say}{" "}
        <span style={{ opacity: 0.5 }}>[{open ? "hide" : "show"}]</span>
      </button>
      {open && (
        // The per-instance detail, kept because it is what found the
        // `security` and `cloud` bugs — just not what you are led with.
        <ul style={instList}>
          {c.instances.map(i => (
            <li key={i} style={{ wordBreak: "break-all" }}>
              {i}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const box: React.CSSProperties = {
  margin: ".5rem 0",
  padding: ".4rem .5rem",
  borderRadius: 3,
  background: "rgba(255,255,255,0.04)",
  border: "1px solid #2a3340",
};
const lbl: React.CSSProperties = { width: "7.2em", opacity: 0.85 };
const note: React.CSSProperties = {
  margin: ".2rem 0 0",
  opacity: 0.7,
  fontSize: "10px",
  lineHeight: 1.45,
};
const lineBtn: React.CSSProperties = {
  display: "block",
  width: "100%",
  textAlign: "left",
  background: "transparent",
  color: "inherit",
  border: 0,
  padding: 0,
  font: "inherit",
  fontSize: "10px",
  lineHeight: 1.45,
  cursor: "pointer",
};
const cell: React.CSSProperties = {
  paddingRight: ".3rem",
  fontFamily: "inherit",
  whiteSpace: "nowrap",
};
const num: React.CSSProperties = { ...cell, textAlign: "right" };
const instList: React.CSSProperties = {
  margin: ".15rem 0 .3rem 3.9em",
  padding: 0,
  listStyle: "none",
  fontSize: "10px",
  lineHeight: 1.5,
  opacity: 0.62,
  maxHeight: "9rem",
  overflowY: "auto",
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
