// SystemGraph — public type contract.
//
// Ported from the standalone `system-graph` D3 engine (TALOS-gsgh.17).
// The engine renders a layered Repo -> App -> Database topology diagram with
// group clustering, collapse/expand, dependency absorption into chips,
// right-click context menus, pin/drag, fuzzy search, saved views, a node
// details rail, a docs tab and SVG/PNG export.
//
// Data is supplied as the `GraphData` contract below (previously injected as
// `window.CATALYST_GRAPH`). Icons are supplied as `GraphIcons` (previously
// `window.CATALYST_ICONS`). Colors/legend are overridable via `SystemGraphConfig`.

import type { CSSProperties } from "react";

/** A node's kind. Drives tier placement, card treatment and legend rows. */
export type NodeKind = "App" | "Database" | "Repo" | "Group" | "Cloud" | "VM";

/** An edge's relationship kind. */
export type EdgeKind =
  | "deployed-from"
  | "owns-db"
  | "serves"
  | "depends-on"
  | "talks-to"
  | "netpol"
  | string;

/** Free-form per-node attributes the engine reads opportunistically. */
export interface GraphNodeAttrs {
  /** Primary ingress host (fallback when `hosts` is absent). */
  host?: string;
  /** Database engine: postgres | dragonfly | clickhouse | minio (default postgres). */
  engine?: string;
  /** Database replica count — rendered as a `×N` chip. */
  replicas?: number;
  /** Cloud instance type (AWS/Crossplane). */
  instanceType?: string;
  /** Cloud region. */
  region?: string;
  /** Cloud public IP — marks the resource internet-reachable. */
  publicIp?: string;
  /** VM power status (KubeVirt), e.g. "Running" | "Stopped". */
  status?: string;
  /** LoadBalancer VIP — rendered as a `vip` chip. */
  vip?: string;
  [key: string]: unknown;
}

/** A single graph node. */
export interface GraphNode {
  id: string;
  kind: NodeKind;
  /** Display name. For Repo nodes a URL is accepted and shortened. */
  name?: string;
  /** Logical group (clustered in the middle tier). Case-insensitive. */
  group?: string;
  namespace?: string;
  /** Explicit GitOps controller; inferred from the deploying repo when absent. */
  gitops?: "flux" | "argocd";
  /** Ingress hostnames (`.talos00` style internal vs public are tinted apart). */
  hosts?: string[];
  /** Optional explicit icon href (overrides the icon map lookup by id). */
  icon?: string;
  /** Optional long description (shown in tooltip + details rail). */
  description?: string;
  attrs?: GraphNodeAttrs;
}

/** A single directed edge. */
export interface GraphEdge {
  src: string;
  dst: string;
  kind: EdgeKind;
}

/** Optional metadata; subtitle counts fall back to live counts when absent. */
export interface GraphMeta {
  generatedAt?: string;
  appCount?: number;
  dbCount?: number;
  repoCount?: number;
  edgeCount?: number;
  note?: string;
  [key: string]: unknown;
}

/**
 * The graph data contract. `nodes` is keyed by id (the shape produced by the
 * system-graph backend / its baked snapshot).
 */
export interface GraphData {
  meta?: GraphMeta;
  nodes: Record<string, GraphNode>;
  edges: GraphEdge[];
}

/**
 * Icon map. `byId` resolves a node id to an icon href; `special` holds the
 * well-known glyphs (db engines, cloud, vm, hub, github, forgejo, group).
 * Hrefs may be relative (resolved against `iconBasePath`) or absolute/data:.
 */
export interface GraphIcons {
  byId?: Record<string, string>;
  special?: Record<string, string>;
}

/** Docs-tab schema payload (the annotation contract + source CRDs). */
export interface GraphSchema {
  annotations?: Array<{
    key?: string;
    drives?: string[];
    description?: string;
    coverage?: {
      declared?: number;
      total?: number;
      missingExamples?: string[];
    };
  }>;
  sources?: Array<{
    kind?: string;
    gvr?: string;
    produces?: string[];
    count?: number;
  }>;
  generatedAt?: string;
}

/** Overridable colors / legend. All fields optional; merged over the defaults. */
export interface SystemGraphConfig {
  /** Fill per node kind (hex). Merged over the synthwave defaults. */
  kindColors?: Partial<Record<NodeKind, string>>;
  /** Stroke per edge kind (hex). Merged over the defaults. */
  edgeColors?: Partial<Record<string, string>>;
}

/** Props for the `SystemGraph` React component. */
export interface SystemGraphProps {
  /** The graph to render. */
  data: GraphData;
  /** Icon map (byId + special). Optional — nodes fall back to a mono-letter box. */
  icons?: GraphIcons;
  /**
   * Prefix prepended to relative icon hrefs (those not starting with
   * `http(s):`, `data:` or `/`). E.g. `"/system-graph/"` so `icons/pg.svg`
   * resolves to `/system-graph/icons/pg.svg`. Default `""`.
   */
  iconBasePath?: string;
  /** Color / legend overrides. */
  config?: SystemGraphConfig;
  /**
   * localStorage key for saved views. Defaults to
   * `"catalyst-system-graph:views"`. Set per-mount to isolate saved views.
   */
  storageKey?: string;
  /**
   * Docs-tab schema. Provide inline, or set `schemaUrl` to fetch it, or omit
   * for the graceful "schema unavailable" state.
   */
  schema?: GraphSchema;
  /** URL to fetch the docs-tab schema from (same-origin JSON). */
  schemaUrl?: string;
  /** Extra class on the root element. */
  className?: string;
  /** Inline style on the root element (it fills its container by default). */
  style?: CSSProperties;
}

/** Options accepted by the imperative engine factory. */
export interface SystemGraphEngineOptions {
  data: GraphData;
  icons?: GraphIcons;
  iconBasePath?: string;
  config?: SystemGraphConfig;
  storageKey?: string;
  schema?: GraphSchema;
  schemaUrl?: string;
}

/** Handle returned by the engine factory. */
export interface SystemGraphEngineHandle {
  /** Re-run layout + draw. */
  render: (opts?: { fit?: boolean }) => void;
  /** Tear down: remove listeners, observers and all DOM created in the root. */
  destroy: () => void;
}
