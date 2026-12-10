/** Node kinds. The first seven are system-graph's intrinsic kinds
 *  (`model.go` KindApp…KindZone); `Group` is renderer-only — a namespace hull,
 *  never emitted by a collector.
 *
 *  `Volume` (PersistentVolumeClaims) and `Zone` (the ingress/DNS layer) are the
 *  two this repo's snapshot was missing entirely. */
export const NODE_KINDS = [
  "App",
  "Database",
  "Repo",
  "Cloud",
  "VM",
  "Volume",
  "Zone",
  "Group",
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];
export const isNodeKind = (k: string): k is NodeKind =>
  (NODE_KINDS as readonly string[]).includes(k);

/** Edge kinds. All eight of system-graph's (`model.go` EdgeServes…EdgeNetpol),
 *  plus `manages` — portfolio-only, Crossplane → the AWS resource kind it
 *  reconciles, which system-graph models through `deployed-from` instead. */
export const EDGE_KINDS = [
  "serves",
  "owns-db",
  "deployed-from",
  "depends-on",
  "owns-volume",
  "ingress",
  "talks-to",
  "netpol",
  "manages",
] as const;
export type EdgeKind = (typeof EDGE_KINDS)[number];
export const isEdgeKind = (k: string): k is EdgeKind =>
  (EDGE_KINDS as readonly string[]).includes(k);

/** The editorial axis. Portfolio-only.
 *
 *  WHAT IT ACTUALLY DECIDES, as of 2026-12-10: the security policy below, and
 *  a node's altitude in the ground-plane layouts. That is all.
 *
 *  It used to say tier decided "grouping, colour and whether a node counts as
 *  a workload", and all three had drifted:
 *
 *    · GROUPING is `GraphNode.group`, which the ingest sets from the
 *      namespace. Tier never touched it.
 *    · COLOUR is `HUE_BY_KIND` in `GraphCanvas.tsx` — by KIND, not tier.
 *    · WORKLOAD counting is `WORKLOAD_KINDS` in `planTour.ts`, also by kind.
 *      Tier appears there only to exclude the security tier. It was by tier
 *      once, and counted 42 PVCs and 2 DNS zones as running workloads.
 *
 *  `security` is the one tier that carries a policy: those nodes are a tool
 *  name and a count, never an enumeration (D13). */
export type Tier = "project" | "platform" | "security" | "data" | "cloud";

/** Which reconciler owns the object, read off the object itself — the Argo
 *  tracking-id annotation or the Flux kustomize label — never inferred from
 *  which namespace it sits in. */
export type GitOps = "flux" | "argocd";

/** Datastore engine. `postgres` is all this snapshot emits today (CNPG); the
 *  rest are system-graph's vocabulary, kept so an ingested payload fits. */
export type DbEngine =
  | "postgres"
  | "dragonfly"
  | "clickhouse"
  | "minio"
  | "s3"
  | "mongodb"
  | "loki"
  | "mimir"
  | "opensearch"
  | "garage"
  | (string & {});

/** How a Volume is backed. A CLASSIFICATION, never the StorageClass name: the
 *  real class names include a security tool's archive and what reads like a
 *  host nickname, so `snapshot-cluster.py` maps provisioners onto these three
 *  through an allowlist and discards the name. Matches system-graph's own
 *  generic fallbacks (`model.go` BackingNFS / BackingLocal / BackingUnknown). */
export type VolumeBacking = "nfs" | "local" | "unknown";

/** Kind-specific property bag, mirroring `graph.Node.Attrs`. Everything is
 *  optional, and every value is a count, an enum or a kind label — the
 *  snapshot never puts an identifier in here. */
export interface NodeAttrs {
  /** Volume: resolved PVC → PV → StorageClass backing class. */
  backing?: VolumeBacking;
  /** Volume: access mode, collapsed to the only distinction that reads —
   *  `rwx` is a share, `rwo` is node-local. */
  access?: "rwo" | "rwx" | "rox";
  /** Volume: PVC phase (`Bound` / `Pending` / `Lost`). */
  phase?: string;
  /** Zone: `lan` for the single-label LAN suffix, `public` for registrable
   *  domains. The zone NAMES are not emitted — one of them matches the
   *  forbidden cluster-node pattern and the others are the operator's own
   *  domains. */
  scope?: "lan" | "public";
  /** Zone: how many apps this DNS surface fronts. */
  appCount?: number;
  /** Zone: how many distinct zones this scope collapses. */
  zoneCount?: number;
  /** App: distinct ingress hostnames routed to it — the count, never the
   *  hostnames. */
  hostCount?: number;
}

export interface GraphNode {
  id: string;
  /** A `NodeKind` — narrow with `isNodeKind()` when you need the union.
   *
   *  Typed `string` rather than `NodeKind`, and that is a known compromise
   *  rather than an oversight. `PlanView.tsx:33` and `:36` build
   *  `Record<GraphNode["kind"], …>` lookup tables with one entry per kind, so a
   *  closed union here makes every kind ADDED to the contract a build break in
   *  the renderer — the union cannot grow until those two maps become
   *  `Partial<Record<NodeKind, …>>` with an explicit fallback for a kind they
   *  do not draw yet. That file is owned elsewhere; until it changes, the
   *  enumeration above is the contract and this field is held open. */
  kind: string;
  name: string;
  /** The editorial bucket the renderer lays out by: usually the namespace, but
   *  `cloud` / `gitops` / `security` / `ingress` for the synthetic tiers. */
  group: string;
  /** The real Kubernetes namespace, which `group` is not when the node sits in
   *  a synthetic bucket. Absent on nodes that are not namespaced at all
   *  (Zone, Repo, the Crossplane/AWS tier). */
  namespace?: string;
  /** Portfolio-only editorial axis — see `Tier`. */
  tier?: Tier;
  gitops?: GitOps;
  /** Icon slug from the app's own `gethomepage.dev/icon` annotation. Only bare
   *  slugs survive: an annotation holding a URL is dropped rather than
   *  published. */
  icon?: string;
  /** DECLARED, NEVER EMITTED by this repo's snapshot — see the file header. */
  description?: string;
  /** DECLARED, NEVER EMITTED by this repo's snapshot. Hostnames are reduced to
   *  `attrs.hostCount` and a Zone node; see the header. */
  hosts?: string[];
  attrs?: NodeAttrs;

  // ── pre-dating `attrs` ───────────────────────────────────────────────────
  // These four are top-level in the committed fixture, so they stay top-level;
  // declaring them is the fix for their having been emitted and undeclared.
  // New depth goes in `attrs`, where system-graph puts all of it.
  /** App: how many of a Helm chart's services were coalesced into this node. */
  parts?: number;
  /** Cloud: how many managed resources of this kind exist. The count is the
   *  whole payload — never which ones. */
  count?: number;
  /** Cloud (Crossplane): how many AWS provider families are installed. */
  providers?: number;
  engine?: DbEngine;
}

/** Edge property bag, mirroring `graph.Edge.Attrs`. */
export interface EdgeAttrs {
  /** `talks-to`: observed forwarded flows (Hubble). Not emitted here. */
  flows?: number;
  /** `talks-to`: dropped flows. Not emitted here. */
  dropped?: number;
}

export interface GraphEdge {
  src: string;
  dst: string;
  kind: EdgeKind;
  /** `serves`: how many ingress routes land on the destination. Top-level in
   *  the committed fixture rather than in `attrs`, same as the node fields. */
  routes?: number;
  attrs?: EdgeAttrs;
}

export interface ClusterMeta {
  generatedAt: string;
  source: string;
  /** Namespaces REPRESENTED in the graph, not the length of the allowlist. */
  namespaces: number;
  note: string;
  /** What the legibility pass dropped or coalesced. Emitted since the first
   *  snapshot; previously undeclared. */
  tailoring?: string;
  /** Projection filters disabled for this response. */
  scrubbingOff?: string[];
}

export interface ClusterSnapshot {
  meta: ClusterMeta;
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
}
