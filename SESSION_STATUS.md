# Session Status — catalyst-ui

<!-- closeout:header -->

**Kind:** React component library · Vite + Storybook · **Tracker:** beads (`bd`) · **Updated:** 2026-12-14
**Pick up here:** `CUI-crd` (in progress — 6 conditional React-hook violations in legacy components) · **Deadline item:** none in this repo; the dated item lives in `../catalyst-portfolio` (a home postcode sits in its git history and that repo still has no remote, so the rewrite is free only until the first push)

<!-- /closeout:header -->

> Maintained by `/closeout-session`. Newest session first. The index keeps the **last 10**;
> older entries move to [`docs/session-archive.md`](docs/session-archive.md).
> See [How this file is maintained](#how-this-file-is-maintained) before editing by hand.

---

## 30-second orientation

A component library consumed by other Catalyst apps. `lib/` is the published surface; `app/`
is the demo site and the library's **first consumer** — which is why the type gate runs
repo-wide rather than over `lib/` alone.

**The live effort is graphing.** As of this session catalyst-ui owns the graph framework:
`InteractiveGraph` replaced `ForceGraph` (breaking), the system-graph runtime moved in, and
layout/search/packing are shared primitives. `../catalyst-portfolio` consumes them and pins a
3.0.1 release. That direction was an open question (`Q9` in the portfolio's `DECISIONS.md`)
and is now settled in code, not just on paper.

If you are here for something else, read [Standing gotchas](#standing-gotchas) first.

<!-- closeout:next -->

## Now / next

|                         |                                                                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Now** — `CUI-crd`     | 6 conditional React-hook violations in legacy components. Already in progress; the only ticket not at a clean stopping point.                                                                                                                     |
| **Next** — `CUI-bt4`    | Restore npm publishing. The portfolio now pins a catalyst-ui release, so the publish path is on someone else's critical path for the first time.                                                                                                  |
| **Then** — `CUI-gy0`    | GitHub Pages deep links 404: no `404.html`, and `App.tsx` never calls `pushState`.                                                                                                                                                                |
| **Then** — `CUI-0x0`    | 5 npm deps imported by `lib/llm` are undeclared; `eventsource-parser` is on the SSE hot path.                                                                                                                                                     |
| **Explicitly NOT next** | Re-porting `lib/components/SystemGraph/engine.ts`. It is the frozen 3,040-line backport and it has been **superseded** — the graph work landed as shared primitives instead. Picking it up would be re-doing finished work from the wrong source. |

<!-- /closeout:next -->

<!-- closeout:sessions -->

### 2026-12-14 — Graph framework consolidated here; the type and test baseline made real

**Commits:** 31 · **Scope:** `lib/graph*`, `lib/components/`, `app/`, `Tiltfile`, `k8s-dev/`

**Filed:** — · **Closed:** — (tracker shows 101 issues, 7 open, 1 in progress)
**Carried:** `CUI-crd` (in progress), `CUI-bt4` (now blocking a downstream consumer), `CUI-gy0`, `CUI-0x0`

The graph question got answered by building it. The system-graph page runtime moved into this
repo, layout algorithms, the search scorer and deterministic masonry packing became shared
primitives, Docker and Mermaid stories migrated onto `InteractiveGraph`, and **`ForceGraph`
was retired** as a breaking change. Embedded SystemGraph instances were isolated — saved views
were leaking between mounts, and the classic runtime needed disposing before remount.

Before any of that, the gates had to mean something. The test suite was reporting 15 failures
in one file that were not real: **Vitest 4 changed `restoreAllMocks` semantics**, so
`console.error` was never restored and each `vi.spyOn` returned the _same_ mock with its
history intact — counts climbed 1, 2, 3 and every `toHaveBeenCalledTimes(1)` after the first
failed. Separately, vitest stopped running entirely mid-session: a stale nested
`@vitest/utils@4.1.1` inside `node_modules/vitest/` shadowed the hoisted 4.1.12 and did not
export a symbol 4.1.12's own internals import.

tsc went 52 → 0 repo-wide. 22 of those vanished with the `papertradarr` proof-of-concept,
deleted whole at the operator's request — it carried a real latent bug (`sharesSold` vs
`sharesold`) nobody would ever have hit. The remaining 30 were mostly unused imports, but five
were genuine API drift: react-markdown v9 removed the `inline` prop, and `ElementType` with no
type argument resolves its props to `never`.

**Costs.** A bulk codemod to strip unused imports took tsc from 52 to **112** by cutting lines
out of multi-line imports. Reverting it, a shell preserve-list silently failed and
`git checkout` wiped six uncommitted files — recovered intact from lefthook's pre-commit
stash. Later a `git add -A` swept the Tilt work into a commit whose message described only
type fixes; split into two. Three self-inflicted, all cheap to recover, all avoidable by
verifying per file instead of per batch.

<!-- /closeout:sessions -->

<!-- closeout:gotchas -->

## Standing gotchas

- **The type gate is repo-wide, deliberately.** `app/` is the library's first consumer; letting
  it rot hides exactly the breakage a real consumer hits. Do not scope `tsc` to `lib/`.
- **A green `vi.spyOn` is not a fresh spy.** Under Vitest 4, `vi.restoreAllMocks()` may leave
  the spy installed, so the next `spyOn` returns the same mock with its call history. Restore
  spies explicitly, or accept accumulating counts.
- **A hoisted dep can be shadowed by a nested stale copy.** `node_modules/<pkg>/node_modules/`
  wins resolution. When a tool fails with "does not provide an export named …", check for a
  second copy before touching any source.
- **An unused binding is not always dead code.** `const x = useSomeHook()` with `x` unused still
  runs the hook; deleting the statement changes behaviour, deleting only the binding does not.
- **Widening a type to satisfy a local error moves it to the caller.** Narrow at the use site.
- **`git add -A` and bulk codemods do not mix with a dirty tree.** lefthook's pre-commit stash
  is the recovery path and it has been needed.

<!-- /closeout:gotchas -->

## How this file is maintained

`/closeout-session` writes it. Entries are derived from `git log` and the tracker, never from
recollection. Decisions and direction belong here; **live health does not** — it is wrong
within a day and misleads whoever is debugging. Keep the index near one screen; the fix for
overflow is archiving and tighter prose.
