// @ts-nocheck
import { coalesceBuckets } from "./operations";
import { fuzzyScore } from "./search";
import { packMasonry } from "./masonry";
import { scopeSystemGraphShell } from "./systemGraphMount";

export interface SystemGraphRuntimeOptions {
  graph?: {
    nodes: Record<string, unknown>;
    edges: readonly unknown[];
    meta?: Readonly<Record<string, unknown>>;
  };
  icons?: {
    byId: Readonly<Record<string, unknown>>;
    special: Readonly<Record<string, unknown>>;
  };
  d3: typeof import("d3");
  /** Defaults to the page's relative API in classic mode. Embedded graphs opt in. */
  apiBase?: string | null;
  /** Supply graph API responses through the host's transport. The signal belongs to this mount. */
  fetchData?: (url: URL, init: RequestInit) => Promise<Response>;
  /** Translate a host node to a topology kind. Return undefined to keep its original kind. */
  classifyNode?: (node: Readonly<Record<string, unknown>>) =>
    "Repo" | "App" | "Cloud" | "VM" | "Database" | "Volume" | "Zone" | undefined;
  /** A positioned container holding a System Graph shell. Omit for the classic page. */
  mount?: HTMLElement;
  /** Persist views and panel positions for this mount. Omit for an ephemeral embedded graph. */
  storageKey?: string;
}

export interface SystemGraphRuntimeHandle {
  destroy(): void;
  setCoalesce(kind: string, axis: string | null): void;
  setAbsorb(changes: Partial<Record<"db" | "repo" | "vol" | "zone", boolean>>): void;
  setEdge(kind: string, enabled: boolean): void;
  setGroupingMode(mode: "node" | "group"): void;
  toggleGroup(group: string): void;
}

/** Mount the renderer against a prepared classic or embedded shell. */
export function runSystemGraph(options: SystemGraphRuntimeOptions): SystemGraphRuntimeHandle {
  const { graph, icons, d3, mount, storageKey, classifyNode, fetchData } = options;
  const apiBase = options.apiBase === undefined ? (mount && !fetchData ? null : "api/") : options.apiBase;
  const shell = scopeSystemGraphShell(mount);
  const { byId, query, queryAll, mode: modeRoot, events: inputTarget } = shell;
  const viewportOrigin = () => mount?.getBoundingClientRect() ?? { left: 0, top: 0 };
  const memory = new Map();
  const viewKey = storageKey ?? (!mount ? "catalyst-system-graph:views" : null);
  const panelKey = storageKey != null ? storageKey + ":panels" : !mount ? "catalyst-system-graph:panels" : null;
  function readStore(slot, key) {
    try { return (key ? JSON.parse(localStorage.getItem(key)) : memory.get(slot)) || {}; }
    catch { return {}; }
  }
  function writeStore(slot, key, value) {
    if (!key) { memory.set(slot, value); return; }
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage off */ }
  }
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const timeouts = new Set();
  const injectedElements = new Set();
  const controlSelections = [];
  const activeMouseGestures = new Map();
  const downloadUrls = new Set();
  const bodyModes = ["clean", "details-open", "docs", "incident", "exposure", "panel-dragging", "touring"];
  const initialBodyModes = bodyModes.filter(mode => modeRoot.classList.contains(mode));
  const initialCheckboxes = Array.from(queryAll('#controls input[type="checkbox"]'))
    .map(input => [input, input.checked, input.indeterminate]);

  function listen(target, type, listener, capture = false) {
    target?.addEventListener(type, listener, { capture, signal });
  }

  function delay(callback, ms) {
    if (signal.aborted) return;
    const timer = setTimeout(() => {
      timeouts.delete(timer);
      callback();
    }, ms);
    timeouts.add(timer);
    return timer;
  }

  function cancelDelay(timer) {
    clearTimeout(timer);
    timeouts.delete(timer);
  }

  function bindControl(selector, type, listener) {
    const selection = d3.selectAll(queryAll(selector)).on(type + ".systemGraph", listener);
    controlSelections.push(selection);
  }

  function trackMouseGesture(behavior, namespace) {
    behavior
      .on("start.lifetime", event => {
        if (event.sourceEvent?.type === "mousedown") {
          activeMouseGestures.set(namespace, event.sourceEvent.view);
        }
      })
      .on("end.lifetime", event => {
        if (event.sourceEvent?.type === "mouseup") activeMouseGestures.delete(namespace);
      });
    return behavior;
  }

  const apiDirectory = apiBase == null ? null : new URL(apiBase.endsWith("/") ? apiBase : apiBase + "/", document.baseURI);
  const requestData = (path: string) => (fetchData ?? fetch)(
    new URL(path, apiDirectory), { headers: { Accept: "application/json" }, signal }
  );
  const resourceUrl = (name: string) => `url(#${shell.id(name)})`;

  const GRAPH = graph?.nodes ? graph : { meta: {}, nodes: {}, edges: [] };

  const KIND_COLOR = { App: "#22d3ee", Database: "#ff2bd6", Repo: "#fbbf24", Group: "#a78bfa",
                       Cloud: "#ff9e2c", VM: "#6d9af6", Volume: "#34d399", Zone: "#38bdf8" };
  const EDGE_COLOR = { "deployed-from": "#fbbf24", "owns-db": "#ff2bd6",
                       "netpol": "#fb7185", "talks-to": "#67e8f9", "owns-volume": "#34d399",
                       "ingress": "#38bdf8" };

  const ALL_NODES  = Object.values(GRAPH.nodes).map(n => ({ ...n, kind: classifyNode?.(n) ?? n.kind }));
  const NODE_BY_ID = new Map(ALL_NODES.map(n => [n.id, n]));
  const ALL_EDGES  = GRAPH.edges.filter(e => NODE_BY_ID.has(e.src) && NODE_BY_ID.has(e.dst));

  const degree = new Map();
  ALL_EDGES.forEach(e => {
    degree.set(e.src, (degree.get(e.src) || 0) + 1);
    degree.set(e.dst, (degree.get(e.dst) || 0) + 1);
  });

  /* Connectivity facts (TALOS-gsgh.22/.24/.25) — built defensively: talks-to /
     netpol edges and their attrs (flows/dropped/ports) may be absent until the
     backend lands them; everything below degrades to empty sets / zero. */
  const flowsOf   = e => (e.attrs && +e.attrs.flows)   > 0 ? +e.attrs.flows   : 0;
  const droppedOf = e => (e.attrs && +e.attrs.dropped) > 0 ? +e.attrs.dropped : 0;
  const portsOf   = e => (e.attrs && e.attrs.ports) ? [].concat(e.attrs.ports).filter(Boolean) : [];
  const DECLARED_PAIRS = new Set();   // netpol   src→dst (declared reachability)
  const OBSERVED_PAIRS = new Set();   // talks-to src→dst (hubble-observed flows)
  ALL_EDGES.forEach(e => {
    if (e.kind === "netpol")   DECLARED_PAIRS.add(e.src + "→" + e.dst);
    if (e.kind === "talks-to") OBSERVED_PAIRS.add(e.src + "→" + e.dst);
  });
  /* direction-tolerant membership — netpol pairs and flow directions rarely
     align 1:1, so a reverse match still counts as covered/observed */
  const pairDeclared = (s, t) => DECLARED_PAIRS.has(s + "→" + t) || DECLARED_PAIRS.has(t + "→" + s);
  const pairObserved = (s, t) => OBSERVED_PAIRS.has(s + "→" + t) || OBSERVED_PAIRS.has(t + "→" + s);
  const FLOW_EDGES = ALL_EDGES.filter(e => e.kind === "talks-to" && flowsOf(e) > 0);
  const fmtFlows = n => n >= 10000 ? Math.round(n / 1000) + "k"
    : n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(n);

  function repoShortName(n) {
    const raw = n.name || n.id;
    if (!/^https?:\/\//.test(raw)) return raw;
    return raw.replace(/\/+$/, "").split("/").pop();
  }
  function repoOrigin(n) {
    if (/forgejo/.test(n.id)) return "forgejo (in-cluster)";
    if (/github\.com/.test(n.id)) return "github";
    return "local";
  }

  const REPOS = ALL_NODES.filter(n => n.kind === "Repo")
    .sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0));
  /* App-like kinds share the middle tier: real Apps, AWS/Crossplane Cloud
     resources and KubeVirt VMs. They group, collapse, absorb, dock and search
     exactly like apps; only the card treatment differs (disp app|cloud|vm). */
  const APPLIKE = k => k === "App" || k === "Cloud" || k === "VM";
  const dispOf  = n => n.kind === "Cloud" ? "cloud" : n.kind === "VM" ? "vm" : "app";
  const CARD_DISP = new Set(["app", "cloud", "vm"]);   // middle-tier card display kinds
  const APPS   = ALL_NODES.filter(n => APPLIKE(n.kind));
  const CLOUDS = ALL_NODES.filter(n => n.kind === "Cloud");
  const VMS    = ALL_NODES.filter(n => n.kind === "VM");
  const DBS  = ALL_NODES.filter(n => n.kind === "Database")
    .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
  /* Volume satellites (TALOS-gsgh.29) — kind:"Volume", id "<ns>/<pvc>", attrs
     {storageClass, capacity, phase, backing}. Built defensively: the backend
     may not emit them yet, in which case VOLS is empty and every volume
     feature below (chips, legend row, toggles, menus) stays invisible. */
  const VOLS = ALL_NODES.filter(n => n.kind === "Volume")
    .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
  /* Zone satellites (ingress rail) — kind:"Zone", id "zone:<z>", attrs
     {zone, scope:"lan"|"public", appCount}. A DNS zone an app is reachable
     under; ingress edges (Zone → App) fan from it. Built defensively: the
     backend may not emit them, in which case ZONES is empty and every zone
     feature (chips, edges, toggles, legend) stays invisible. */
  const ZONES = ALL_NODES.filter(n => n.kind === "Zone")
    .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
  const HUB  = REPOS.find(n => n.id === "talos-homelab") || REPOS[0] || null;
  const HUB_ID = HUB ? HUB.id : null;

  /* Clustering dimension (TALOS-gsgh.20). Two switchable modes drive EVERY place
     the graph clusters (layout, collapse, absorb-by-group, super-nodes, views):
     - "group" (default): the gethomepage group (node.group), the original behavior.
     - "node": the physical Talos node the workload runs on (attrs.node); app-like
       nodes with no placement (LB-only apps, Cloud with no pod) pool into one
       "unscheduled · external" cluster.
     Bucketing is CASE-INSENSITIVE ("monitoring" and "Monitoring" are one group);
     the rendered label is the canonical casing — title-cased when seen, else the
     most frequent original spelling. Talos node names are already lowercase. */
  let groupingMode = "group";                 // "group" | "node"
  const UNSCHEDULED_LABEL = "unscheduled · external";

  /* ── AXIS registry (TALOS-gsgh): an "axis" is a single key function over a node.
     The SAME axes drive two renderings — CLUSTERING (group-by mode: members shown
     in a box) and COALESCING (rollup: members merged into one ×N node). Defining
     the key functions once here is the shared primitive behind both; group/node
     are just the two axes the clustering toggle exposes. (The backend NFS-export
     dedup is the same grouping shape but a data-IDENTITY merge in Go — see
     server/internal/graph/storage.go — intentionally NOT folded into this view
     transform.) */
  const AXIS_KEYS = {
    node:         n => (n.attrs && n.attrs.node) ? String(n.attrs.node) : UNSCHEDULED_LABEL,
    group:        n => String(n.group || ""),
    namespace:    n => String(n.namespace || n.group || ""),
    engine:       n => String((n.attrs && n.attrs.engine) || "db").toLowerCase(),
    storageClass: n => String((n.attrs && (n.attrs.storageClass || n.attrs.backing)) || "—"),
    backing:      n => String((n.attrs && n.attrs.backing) || "—"),
    location:     n => String((n.attrs && n.attrs.location) || "unplaced"),
    exposure:     n => String((n.attrs && n.attrs.exposure) || "internal"),
    all:          () => "all",
  };
  /* The raw cluster value of a node under the ACTIVE grouping mode — reuses the
     axis key fns above, so clustering and coalescing share one axis concept. */
  const clusterValueOf = n => AXIS_KEYS[groupingMode === "node" ? "node" : "group"](n);
  const groupKeyOf = n => clusterValueOf(n).toLowerCase();

  /* Group aggregates — recomputed by rebuildGroups() whenever the mode flips, so
     downstream code (buildDisplay / computeLayout / remap) always reads current
     clustering. In "group" mode a singleton group pools into "standalone"; in
     "node" mode every distinct node (and the unscheduled bucket) keeps its own
     box so the label always names the Talos node. */
  let groupCount, canonicalGroupLabel, GROUPS, groupMembers;
  let displayGroup = () => "standalone";

  function rebuildGroups() {
    groupCount = new Map();                   // lower key -> member count
    const groupCasings = new Map();           // lower key -> Map(original label -> count)
    APPS.forEach(n => {
      const k = groupKeyOf(n);
      groupCount.set(k, (groupCount.get(k) || 0) + 1);
      if (!groupCasings.has(k)) groupCasings.set(k, new Map());
      const m = groupCasings.get(k);
      const label = clusterValueOf(n);
      m.set(label, (m.get(label) || 0) + 1);
    });
    canonicalGroupLabel = new Map();          // lower key -> display label
    groupCasings.forEach((m, k) => {
      let best = null;
      m.forEach((cnt, label) => {
        const cap = /^[A-Z]/.test(label);
        if (!best
            || (cap && !best.cap)
            || (cap === best.cap && cnt > best.cnt)
            || (cap === best.cap && cnt === best.cnt && label < best.label)) {
          best = { label, cnt, cap };
        }
      });
      canonicalGroupLabel.set(k, best.label);
    });
    displayGroup = groupingMode === "node"
      ? (n => canonicalGroupLabel.get(groupKeyOf(n)))
      : (n => (groupCount.get(groupKeyOf(n)) >= 2 ? canonicalGroupLabel.get(groupKeyOf(n)) : "standalone"));
    GROUPS = [...new Set(APPS.map(displayGroup))];
    groupMembers = new Map(GROUPS.map(g => [g, APPS.filter(a => displayGroup(a) === g)]));
  }
  rebuildGroups();

  const collapsed = new Set();
  const hidden = new Set();                // original node ids hidden via context menu
  /* The talos-homelab Flux hub is a deployed-from target of ~every app — a
     universal-degree node that adds noise, not signal. Hide it by DEFAULT; a
     dedicated "homelab hub" toggle (controls panel) brings it back. Its edges
     drop automatically (buildDisplay filters hidden endpoints). */
  if (HUB_ID) hidden.add(HUB_ID);
  let absorbDb = false;                    // databases folded into owner-card chips
  let absorbRepo = false;                  // repos folded into card chips
  /* Volumes default ABSORBED (TALOS-gsgh.29): a PVC is a "vol" chip on its
     owning App/Database card, never a standalone node + edge, unless released —
     the no-spaghetti requirement. Same xor-override machinery as db/repo. */
  let absorbVol = true;                    // volumes folded into owner-card chips
  let absorbZone = true;                   // ingress zones folded into app-card chips
  const absorbXorDb   = new Set();         // per-node override: flips the global db-absorb
  const absorbXorRepo = new Set();         // per-node override: flips the global repo-absorb
  const absorbXorVol  = new Set();         // per-owner override: flips the global vol-absorb
  const absorbXorZone = new Set();         // per-APP  override: flips the global zone-absorb
  const effAbsorbDb   = id => absorbDb   !== absorbXorDb.has(id);
  const effAbsorbRepo = id => absorbRepo !== absorbXorRepo.has(id);
  const effAbsorbVol  = id => absorbVol  !== absorbXorVol.has(id);
  const effAbsorbZone = id => absorbZone !== absorbXorZone.has(id);   // id = app id (ingress dst)

  /* Auto-release heuristics (user-approved defaults). The per-owner absorb above
     is too coarse to say "this ONE shared volume is a node but that single-owner
     one stays a chip", so a per-SATELLITE override forces specific volumes/zones
     to render standalone (node + edges) regardless of owner absorb:
     - a Volume with >= 2 distinct owners is the interesting shared hub → released
       so every consumer's owns-volume edge is drawn into the one node;
     - a PUBLIC DNS zone (scope != "lan") is the external-ingress surface → released;
       the LAN zone (talos00, ~60 apps) stays absorbed so it is not a hairball.
     Both are seeds the user can still clear via the absorb toggle / context menu.
     The Sets are SEEDED below, after the satellite maps (ownersOfVol/appsOfZone)
     are built — they must not be read before that. */
  const forceReleaseVol  = new Set();
  const forceReleaseZone = new Set();
  const volReleased  = v => forceReleaseVol.has(v.id);
  const zoneReleased = z => forceReleaseZone.has(z.id);

  /* ── COALESCE: a general rollup view-transform (TALOS-gsgh). For a KIND with an
     active axis, all its visible nodes sharing an axis key MERGE into one ×N
     rollup node; member edges re-point onto the rollup and dedup (buildDisplay).
     This is the generalized form of what the backend already does for ingress
     zones (coalesce apps by DNS zone) and NFS exports (coalesce PVCs by export);
     the "all" axis = collapse the whole kind to one node (absorb-by-class). OFF
     for every kind by default, so the baseline view is unchanged.

     Axes are AUTO-DISCOVERED from the data (availableAxes): any categorical field
     (intrinsic or attrs.*) that actually GROUPS the kind's nodes becomes an axis
     with zero code change when the backend adds a new attr. */
  const ROLL_TIER = { Repo: "left", Database: "right", Volume: "right", Cloud: "right", VM: "right", App: "mid" };
  const COALESCE_KINDS = ["App", "Database", "Volume", "Repo", "Cloud", "VM"];
  /* id-like / free-form / continuous fields never group usefully — exclude them. */
  const AXIS_BLOCKLIST = new Set(["id", "name", "host", "hosts", "icon", "description",
    "nfsPath", "nfsServer", "capacity", "appCount", "zone", "pvc", "vip", "publicIp", "publicHost",
    "bucketArn", "bucketName"]);
  /* preferred ordering for the known-good axes; everything else sorts after, A-Z. */
  const AXIS_ORDER = ["engine", "storageClass", "backing", "location", "node", "exposure", "namespace", "group", "gitops"];
  const fieldVal = (n, f) => {
    const v = (n.attrs && n.attrs[f] != null) ? n.attrs[f] : n[f];
    return (v == null || v === "") ? null : String(v);
  };
  const axisKeyFn = axis => axis === "all" ? () => "all" : (n => fieldVal(n, axis) || "(none)");
  const _axisCache = new Map();
  function availableAxes(kind) {
    if (_axisCache.has(kind)) return _axisCache.get(kind);
    const nodes = ALL_NODES.filter(n => n.kind === kind);
    const cand = new Set(["namespace", "group", "gitops"]);
    nodes.forEach(n => { if (n.attrs) Object.keys(n.attrs).forEach(k => cand.add(k)); });
    const axes = [];
    cand.forEach(f => {
      if (AXIS_BLOCKLIST.has(f)) return;
      const vals = new Set();
      nodes.forEach(n => { const v = fieldVal(n, f); if (v != null) vals.add(v); });
      // qualifies when it REDUCES: >=2 distinct, and not ~unique-per-node.
      if (vals.size >= 2 && vals.size <= Math.min(30, nodes.length - 1)) axes.push({ field: f, count: vals.size });
    });
    axes.sort((a, b) => {
      const ia = AXIS_ORDER.indexOf(a.field), ib = AXIS_ORDER.indexOf(b.field);
      if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      return a.field.localeCompare(b.field);
    });
    if (nodes.length >= 2) axes.push({ field: "all", count: 1 });   // collapse-to-one is always offered
    _axisCache.set(kind, axes);
    return axes;
  }
  const coalesceAxis = new Map();              // kind -> axis field (absent = expanded)
  const coalesceActive = kind => !!coalesceAxis.get(kind);
  function setCoalesce(kind, axis) {
    if (axis) coalesceAxis.set(kind, axis); else coalesceAxis.delete(kind);
    if (typeof syncCoalesceUI === "function") syncCoalesceUI();
    render({ fit: true });
  }
  /* Per-edge docking: host node id -> Map(dockKey -> {nbrId, kind}).
     A docked edge folds its neighbor into the host card as a mini-card. */
  const edgeDock = new Map();
  const dockKeyOf = (nbrId, kind) => nbrId + "|" + kind;
  const isDocked = (hostId, nbrId, kind) =>
    hostId != null && edgeDock.has(hostId) && edgeDock.get(hostId).has(dockKeyOf(nbrId, kind));
  /* An edge is consumed (not drawn) when it is docked as a mini-card or folded
     into a chip by the effective absorb state of its source. */
  function edgeConsumed(e) {
    if (isDocked(e.src, e.dst, e.kind) || isDocked(e.dst, e.src, e.kind)) return true;
    const srcKind = NODE_BY_ID.get(e.src).kind;
    /* A coalesced kind's edges must NOT be folded into chips — they re-point to
       the kind's rollup node instead (see remap in buildDisplay). */
    if (e.kind === "owns-db" && effAbsorbDb(e.src) && !coalesceActive("Database")) return true;
    /* owns-volume: src = owner. A force-released (shared) volume is NEVER folded,
       so every consumer's edge is drawn into the single shared node. */
    if (e.kind === "owns-volume" && effAbsorbVol(e.src) && !forceReleaseVol.has(e.dst) && !coalesceActive("Volume")) return true;
    /* ingress: zone → app, so the owner of the chip is the app (dst). A
       force-released (public) zone is never folded. */
    if (e.kind === "ingress" && effAbsorbZone(e.dst) && !forceReleaseZone.has(e.src)) return true;
    if (e.kind === "deployed-from" && APPLIKE(srcKind) && effAbsorbRepo(e.src) && !coalesceActive("Repo")) return true;
    if (e.kind === "deployed-from" && srcKind === "Database" && absorbRepo && !coalesceActive("Repo")) return true;
    return false;
  }
  function dockEdge(hostId, nbrId, kind) {
    if (!edgeDock.has(hostId)) edgeDock.set(hostId, new Map());
    edgeDock.get(hostId).set(dockKeyOf(nbrId, kind), { nbrId, kind });
    render({ fit: false });
  }
  function releaseDock(hostId, nbrId, kind) {
    const m = edgeDock.get(hostId);
    if (m) { m.delete(dockKeyOf(nbrId, kind)); if (!m.size) edgeDock.delete(hostId); }
    render({ fit: false });
  }
  /* true when the node hosts at least one visible docked neighbor — such a
     node must render standalone so the mini-cards have somewhere to live */
  function hostsDock(id) {
    const m = edgeDock.get(id);
    return !!m && [...m.values()].some(x => !hidden.has(x.nbrId));
  }
  function dockSub(nbr) {
    if (nbr.kind === "Database") return "db · " + engineOf(nbr) + (nbr.attrs && nbr.attrs.replicas ? ` ×${nbr.attrs.replicas}` : "");
    if (nbr.kind === "Volume") {
      const at = nbr.attrs || {};
      const bits = [at.backing || at.storageClass, at.capacity].filter(Boolean);
      return bits.length ? "vol · " + bits.join(" · ") : "vol";
    }
    if (nbr.kind === "Repo") return "repo · " + repoOrigin(nbr);
    if (nbr.kind === "Cloud") return "cloud · " + ((nbr.attrs && nbr.attrs.region) || "aws");
    if (nbr.kind === "VM") return "vm · " + String((nbr.attrs && nbr.attrs.status) || "kubevirt").toLowerCase();
    return "app · " + (nbr.namespace || nbr.group || "");
  }
  function dockedListOf(id) {
    const m = edgeDock.get(id);
    if (!m) return [];
    return [...m.values()].filter(x => !hidden.has(x.nbrId)).map(x => {
      const nbr = NODE_BY_ID.get(x.nbrId);
      const icon = ICONS.byId[nbr.id]
        || (nbr.kind === "Database" ? DB_ICON(engineOf(nbr))
          : nbr.kind === "Volume" ? VOL_ICON
          : nbr.kind === "Cloud" ? SPECIAL.cloud
          : nbr.kind === "VM" ? SPECIAL.vm
          : nbr.kind === "Repo" ? (nbr.id === HUB_ID ? ICONS.special.hub
            : repoOrigin(nbr).startsWith("forgejo") ? ICONS.special.forgejo : ICONS.special.github)
          : null) || null;
      return { nbrId: x.nbrId, kind: x.kind, nkind: nbr.kind,
               name: nbr.kind === "Repo" ? repoShortName(nbr) : (nbr.name || nbr.id),
               sub: dockSub(nbr), icon };
    });
  }
  const manualPos = new Map();             // display node id -> {x,y} pinned by drag / pin
  const manualGroupPos = new Map();        // group -> {x,y} pinned cluster center
  let lastDisp = null, lastClusters = null;

  /* Satellite maps for absorb mode. */
  const dbsOfApp  = new Map();   // appId -> [db nodes]
  const ownersOfDb = new Map();  // dbId -> [owner app ids]
  const repoOfApp = new Map();   // appId -> repo node
  const volsOfOwner = new Map(); // owner (App/Database) id -> [volume nodes]
  const ownersOfVol = new Map(); // volId -> [owner ids]
  /* ingress rail satellite maps: an ingress edge is Zone → App, so the App is
     the edge DST (its "owner" of the zone chip) and the Zone is the shared hub. */
  const zonesOfApp = new Map();  // appId  -> [zone nodes]
  const appsOfZone = new Map();  // zoneId -> [app ids]
  ALL_EDGES.forEach(e => {
    if (e.kind === "owns-db") {
      const db = NODE_BY_ID.get(e.dst);
      if (!dbsOfApp.has(e.src)) dbsOfApp.set(e.src, []);
      dbsOfApp.get(e.src).push(db);
      if (!ownersOfDb.has(e.dst)) ownersOfDb.set(e.dst, []);
      ownersOfDb.get(e.dst).push(e.src);
    } else if (e.kind === "owns-volume") {
      const vol = NODE_BY_ID.get(e.dst);
      if (vol && vol.kind === "Volume") {
        if (!volsOfOwner.has(e.src)) volsOfOwner.set(e.src, []);
        volsOfOwner.get(e.src).push(vol);
        if (!ownersOfVol.has(e.dst)) ownersOfVol.set(e.dst, []);
        ownersOfVol.get(e.dst).push(e.src);
      }
    } else if (e.kind === "ingress") {
      const zone = NODE_BY_ID.get(e.src);
      if (zone && zone.kind === "Zone") {
        if (!zonesOfApp.has(e.dst)) zonesOfApp.set(e.dst, []);
        zonesOfApp.get(e.dst).push(zone);
        if (!appsOfZone.has(e.src)) appsOfZone.set(e.src, []);
        appsOfZone.get(e.src).push(e.dst);
      }
    } else if (e.kind === "deployed-from" && APPLIKE(NODE_BY_ID.get(e.src).kind)) {
      repoOfApp.set(e.src, NODE_BY_ID.get(e.dst));
    }
  });
  /* seed the auto-release overrides now that ownersOfVol / appsOfZone exist:
     shared (>= 2-owner) volumes and public DNS zones default to standalone nodes. */
  VOLS.filter(v => new Set(ownersOfVol.get(v.id) || []).size >= 2)
    .forEach(v => forceReleaseVol.add(v.id));
  ZONES.filter(z => String((z.attrs && z.attrs.scope) || "").toLowerCase() !== "lan")
    .forEach(z => forceReleaseZone.add(z.id));

  const repoOfDb = new Map(ALL_EDGES
    .filter(e => e.kind === "deployed-from" && NODE_BY_ID.get(e.src).kind === "Database")
    .map(e => [e.src, NODE_BY_ID.get(e.dst)]));

  const appsOfRepo = new Map();   // repoId -> [app ids]
  repoOfApp.forEach((r, appId) => {
    if (!appsOfRepo.has(r.id)) appsOfRepo.set(r.id, []);
    appsOfRepo.get(r.id).push(appId);
  });
  const dbsOfRepo = new Map();    // repoId -> [db ids]
  repoOfDb.forEach((r, dbId) => {
    if (!dbsOfRepo.has(r.id)) dbsOfRepo.set(r.id, []);
    dbsOfRepo.get(r.id).push(dbId);
  });

  /* GitOps controller + ingress hosts — data-contract fields with graceful
     defaults: node.gitops: "flux"|"argocd" (fallback: inferred from the
     deploying repo — hub repo = flux, app repos = argocd);
     node.hosts: string[] (fallback: [attrs.host]). */
  const FLUX_ICON = "icons/flux-cd.svg";
  const ARGO_ICON = "icons/argo-cd.svg";
  function gitopsOf(n) {
    const orig = NODE_BY_ID.get(n.id) || n;
    if (orig.gitops === "flux" || orig.gitops === "argocd") return orig.gitops;
    const r = orig.kind === "Database" ? repoOfDb.get(orig.id) : repoOfApp.get(orig.id);
    if (!r) return null;
    return r.id === HUB_ID ? "flux" : "argocd";
  }
  function hostsOf(n) {
    const orig = NODE_BY_ID.get(n.id) || n;
    if (Array.isArray(orig.hosts) && orig.hosts.length) return orig.hosts;
    return (orig.attrs && orig.attrs.host) ? [orig.attrs.host] : [];
  }
  function gitopsChip(n) {
    const g = gitopsOf(n);
    if (!g) return null;
    return g === "flux"
      ? { kind: "flux", text: "flux", icon: FLUX_ICON }
      : { kind: "argo", text: "argo", icon: ARGO_ICON };
  }

  function repoChip(r) {
    return { kind: "repo", text: repoShortName(r),
             icon: (r.id === HUB_ID ? ICONS.special.hub
                   : repoOrigin(r).startsWith("forgejo") ? ICONS.special.forgejo
                   : ICONS.special.github) || null };
  }
  function dbChip(db) {
    const r = db.attrs && db.attrs.replicas;
    const sh = engineShort(db);
    return { kind: "db", text: r ? `${sh} ×${r}` : sh, icon: DB_ICON(engineOf(db)) };
  }
  /* new-kind card chips: LoadBalancer VIP, internet-reachable Cloud, VM status */
  const vipChip = n => (n.attrs && n.attrs.vip)
    ? { kind: "vip", text: "vip " + n.attrs.vip, icon: null } : null;
  const cloudPublic = n => !!(n.attrs && n.attrs.publicIp) || hostsOf(n).some(h => !/\.talos00$/.test(h));
  const cloudChip = n => cloudPublic(n) ? { kind: "pub", text: "⇡ internet", icon: null } : null;
  function vmChip(n) {
    const st = String((n.attrs && n.attrs.status) || "unknown");
    return { kind: /^running$/i.test(st) ? "vm-run" : "vm-stop", text: st.toLowerCase(), icon: null };
  }
  const chipWidth = c => 6 + 12 + (c.text ? 4 + c.text.length * 4.8 : 0) + 7;
  /* Chip rows wrap (TALOS-gsgh.30): absorption chips keep accumulating
     (gitops, db ×N, repo, vip, vm status, …volumes next), so a card lays its
     chips out in as many rows as needed instead of growing arbitrarily wide. */
  const CHIP_ROW_H  = 22;    // vertical rhythm of one chip row (chip is 17 tall)
  const CHIP_WRAP_W = 170;   // minimum content width chips may wrap within
  const CARD_MIN_W  = 150;   // app/cloud/vm/super cards never get narrower

  /* ------------------------- ICONS + CARD CONTENT -------------------------- */
  const ICONS = icons || { byId: {}, special: {} };
  /* Vendored fallbacks keep new kinds rendering even against an older icons.js */
  const SPECIAL = Object.assign({
    cloud: "icons/aws.svg", vm: "icons/kubevirt.svg",
    volume: "icons/mdi-harddisk.svg",
    "db-postgres": "icons/postgres.svg", "db-dragonfly": "icons/dragonfly.svg",
    "db-clickhouse": "icons/clickhouse.svg", "db-minio": "icons/minio.svg"
  }, ICONS.special);
  /* Database engines — attrs.engine: postgres (CNPG default) | dragonfly |
     clickhouse | minio. Unknown or absent engines default to postgres. */
  const ENGINE_SHORT = { postgres: "pg", dragonfly: "dfly", clickhouse: "ch", minio: "minio" };
  const engineOf = n => String((n.attrs && n.attrs.engine) || "postgres").toLowerCase();
  const engineShort = n => ENGINE_SHORT[engineOf(n)] || engineOf(n);
  const DB_ICON = e => SPECIAL["db-" + e] || SPECIAL["db-postgres"] || ICONS.special.db || null;

  /* Volume helpers (TALOS-gsgh.29). backing ∈ local-path | fatboy-nfs-appdata |
     synology-nfs (the homelab storage classes); anything matching /nfs/ tints
     as network storage, everything else as local NVMe. All attrs optional. */
  const VOL_ICON = SPECIAL.volume || null;
  const volShortName = v => v.name || String(v.id).split("/").pop();
  const volBacking = v => String((v.attrs && (v.attrs.backing || v.attrs.storageClass)) || "");
  const volBackingClass = v => /nfs/i.test(volBacking(v)) ? "nfs" : "local";
  const volChip = v => ({
    kind: "vol-" + volBackingClass(v),
    text: (v.attrs && v.attrs.capacity) ? "vol " + v.attrs.capacity : "vol",
    icon: VOL_ICON
  });
  /* uniform-backing aggregate chip for a volume set (busy cards / super-cards) */
  function volAggChip(vols) {
    const classes = [...new Set(vols.map(volBackingClass))];
    return { kind: classes.length === 1 ? "vol-" + classes[0] : "vol-mix",
             text: vols.length > 1 ? `vol ×${vols.length}`
               : (vols[0].attrs && vols[0].attrs.capacity ? "vol " + vols[0].attrs.capacity : "vol"),
             icon: VOL_ICON };
  }
  /* the chip row for one owner card: individual capacity chips, folding into a
     single ×N aggregate when a card owns a small fleet of PVCs */
  function volChipsFor(ownerId) {
    const vols = (volsOfOwner.get(ownerId) || []).filter(v =>
      !hidden.has(v.id) && !isDocked(ownerId, v.id, "owns-volume") && !volReleased(v));
    if (!vols.length) return [];
    return vols.length <= 3 ? vols.map(volChip) : [volAggChip(vols)];
  }

  /* ingress-zone chip for an app card (the zone the app is reachable under). lan
     zones show "⇡ talos00"; public zones carry the zone glyph + registrable name.
     Force-released (public) zones are standalone nodes, never chips. */
  const ZONE_GLYPH = "⇡";
  const zoneChip = z => ({ kind: "zone-" + (String((z.attrs && z.attrs.scope) || "lan").toLowerCase()),
    text: ZONE_GLYPH + " " + (z.name || String(z.id).replace(/^zone:/, "")), icon: null });
  function zoneChipsFor(appId) {
    const zones = (zonesOfApp.get(appId) || []).filter(z =>
      !hidden.has(z.id) && !isDocked(appId, z.id, "ingress") && !zoneReleased(z));
    if (!zones.length) return [];
    return zones.map(zoneChip);
  }

  const MONO_W = 6.4;   // px/char @10.5px JetBrains Mono
  const SUB_W  = 5.1;   // px/char @8.5px

  const HUB_DEPLOYS = ALL_EDGES.filter(e =>
    e.kind === "deployed-from" && e.dst === HUB_ID && NODE_BY_ID.get(e.src).kind === "App").length;

  function decorate(n) {
    if (n.disp === "app") {
      const orig = NODE_BY_ID.get(n.id);
      n.sub = groupKeyOf(orig) !== String(displayGroup(orig)).toLowerCase()
        ? `${n.namespace} · ${n.group}` : (n.namespace || "");
      const hosts = hostsOf(orig);
      n.hostLines = (hosts.length ? hosts : [n.id]).map(h => ({ text: "⤷ " + h, pub: !/\.talos00$/.test(h) }));
      n.icon = ICONS.byId[n.id] || null;
      n.iconSz = 18;
      const hostW = Math.max(...n.hostLines.map(h => h.text.length * SUB_W));
      n.w = Math.max(CARD_MIN_W, 12 + 18 + 8 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W, hostW) + 12);
      n.h = 52 + (n.hostLines.length - 1) * 11;
    } else if (n.disp === "cloud" || n.disp === "vm") {
      /* Cloud = AWS/Crossplane resource; VM = KubeVirt machine. Both read as
         middle-tier cards: subtitle carries the kind facts, host lines list
         ingress routes (public tinted) and — for Cloud — the public IP. */
      const orig = NODE_BY_ID.get(n.id) || n;
      const at = orig.attrs || {};
      if (n.disp === "cloud") {
        const bits = [at.instanceType, at.region].filter(Boolean);
        n.sub = bits.length ? bits.join(" · ") : "aws · crossplane";
      } else {
        n.sub = "kubevirt" + (n.namespace ? " · " + n.namespace : "");
      }
      const hosts = hostsOf(orig);
      n.hostLines = hosts.map(h => ({ text: "⤷ " + h, pub: !/\.talos00$/.test(h) }));
      if (n.disp === "cloud" && at.publicIp) n.hostLines.push({ text: "⇡ " + at.publicIp, pub: true });
      n.icon = ICONS.byId[n.id] || (n.disp === "cloud" ? SPECIAL.cloud : SPECIAL.vm) || null;
      n.iconSz = 18;
      const hostW = n.hostLines.length ? Math.max(...n.hostLines.map(h => h.text.length * SUB_W)) : 0;
      n.w = Math.max(CARD_MIN_W, 12 + 18 + 8 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W, hostW) + 12);
      n.h = n.hostLines.length ? 52 + (n.hostLines.length - 1) * 11 : 42;
    } else if (n.disp === "db") {
      const r = n.attrs && n.attrs.replicas;
      const eng = engineOf(n);
      n.sub = r ? `${eng} · ×${r}` : eng;
      n.icon = DB_ICON(eng);
      n.iconSz = 18;
      n.w = 12 + 18 + 8 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W) + 12;
      n.h = 40;
    } else if (n.disp === "vol") {
      /* released / orphan Volume — a compact storage card: PVC name on top,
         storageClass · capacity · phase underneath, disk icon, emerald theme */
      const at = n.attrs || {};
      const bits = [at.storageClass, at.capacity, at.phase].filter(Boolean);
      n.sub = bits.length ? bits.join(" · ") : "persistent volume";
      n.icon = VOL_ICON;
      n.iconSz = 16;
      n.w = 12 + 16 + 8 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W) + 12;
      n.h = 38;
    } else if (n.disp === "zone") {
      /* released ingress zone — a compact DNS-surface card: zone name on top,
         "<scope> · <n> apps" underneath, ⇡ glyph, sky-blue theme */
      const at = n.attrs || {};
      const scope = String(at.scope || "lan").toLowerCase();
      const nApps = (at.appCount != null) ? at.appCount : (appsOfZone.get(n.id) || []).length;
      n.sub = `${scope} · ${nApps} ${nApps === 1 ? "app" : "apps"}`;
      n.icon = null;
      n.glyph = ZONE_GLYPH;
      n.iconSz = 16;
      n.w = 12 + 16 + 8 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W) + 12;
      n.h = 38;
    } else if (n.disp === "repo") {
      if (n.id === HUB_ID) {
        n.sub = `deploys ${HUB_DEPLOYS} apps · flux gitops`;
        n.icon = ICONS.special.hub || null;
        n.iconSz = 40;
        n.w = 14 + 40 + 11 + Math.max(n.label.length * 10, n.sub.length * SUB_W + 10) + 14;
        n.h = 78;
      } else {
        n.sub = "";
        n.icon = (repoOrigin(n).startsWith("forgejo") ? ICONS.special.forgejo : ICONS.special.github) || null;
        n.iconSz = 16;
        n.w = 10 + 16 + 7 + n.label.length * MONO_W + 10;
        n.h = 30;
      }
    } else if (n.disp === "super") {
      n.sub = `${n.count} ${n.mixed ? "nodes" : "apps"}`;
      n.icon = ICONS.special.group || null;
      n.iconSz = 20;
      n.w = Math.max(CARD_MIN_W, 12 + 20 + 8 + Math.max(n.label.length * 7.4, n.sub.length * SUB_W) + 34);
      n.h = 48;
    } else if (n.disp === "roll") {
      /* coalesce rollup — a ×N card tinted with the kind's color; "∑" glyph,
         subtitle names the axis it was rolled along. The ×N rides the super-badge. */
      n.sub = `${n.count} ${n.rollKind.toLowerCase()}${n.count === 1 ? "" : "s"} · by ${n.rollAxis}`;
      n.icon = null;
      n.glyph = "∑";
      n.iconSz = 18;
      n.rollColor = KIND_COLOR[n.rollKind] || "#9fb0c7";
      n.w = Math.max(CARD_MIN_W, 12 + 18 + 8 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W) + 34);
      n.h = 48;
    }
    if (n.docked && n.docked.length) {
      const dockW = Math.max(...n.docked.map(dk =>
        8 + (dk.icon ? 20 : 0) + Math.max(dk.name.length * 5.8, dk.sub.length * 4.7) + 20));
      n.w = Math.max(n.w, 10 + dockW + 10);
      n.dockH = n.docked.length * 30 + 4;
      n.h += n.dockH;
    }
    if (n.chips && n.chips.length) {
      /* wrap chips into rows no wider than the card's content width (or the
         wrap floor) — multi-chip absorption stacks instead of clipping */
      const avail = Math.max(n.w - 20, CHIP_WRAP_W);
      const rows = [];
      let row = [], rw = 0;
      n.chips.forEach(c => {
        const w = chipWidth(c);
        const need = (row.length ? 6 : 0) + w;
        if (row.length && rw + need > avail) { rows.push(row); row = []; rw = 0; }
        row.push(c);
        rw += (row.length > 1 ? 6 : 0) + w;
      });
      if (row.length) rows.push(row);
      n.chipRows = rows;
      const widest = Math.max(...rows.map(r =>
        r.reduce((a, c) => a + chipWidth(c), 0) + (r.length - 1) * 6));
      n.w = Math.max(n.w, 10 + widest + 10);
      n.chipH = rows.length * CHIP_ROW_H + 4;
      n.h += n.chipH;
    }
    return n;
  }

  /* ----------------------------- DISPLAY MODEL ----------------------------- */
  function buildDisplay() {
    const nodes = [];
    const nodeById = new Map();
    const push = n => { nodes.push(n); nodeById.set(n.id, n); };

    /* ── coalesce rollups (TALOS-gsgh): for each kind with an active axis, merge
       its visible nodes into one ×N rollup per axis key. coalesceRemap re-points
       member edges onto the rollup; the edge aggregation below dedups + drops the
       self-loops that result. Members are then SKIPPED by their own render loop. */
    const coalesceRemap = new Map();      // member id -> rollup id
    const rollupNodes = [];
    [...coalesceAxis.keys()].forEach(kind => {
      const axis = coalesceAxis.get(kind);
      if (!axis) return;
      const keyFn = axisKeyFn(axis);
      const byKey = coalesceBuckets(
        ALL_NODES.filter(n => n.kind === kind && !hidden.has(n.id)),
        keyFn,
      );
      [...byKey.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).forEach(([k, members]) => {
        const id = "coalesce:" + kind + ":" + k;
        members.forEach(m => coalesceRemap.set(m.id, id));
        rollupNodes.push({ id, kind, disp: "roll", coalesced: true, rollKind: kind, rollAxis: axis,
          rollTier: ROLL_TIER[kind] || "right", name: String(k), label: String(k),
          count: members.length, memberIds: members.map(m => m.id), attrs: {} });
      });
    });
    const coalesced = id => coalesceRemap.has(id);

    /* H2: a repo stays standalone while ANY visible consumer still needs the
       edge drawn (isn't chip-folding or mini-card-docking it). */
    const repoNeeded = r => {
      if (hostsDock(r.id)) return true;   // hosts docked mini-cards
      const apps = (appsOfRepo.get(r.id) || []).filter(a => !hidden.has(a));
      const dbs  = (dbsOfRepo.get(r.id)  || []).filter(d => !hidden.has(d));
      if (!apps.length && !dbs.length) return !absorbRepo;   // orphan repo: global toggle
      if (apps.some(a => !effAbsorbRepo(a) && !isDocked(a, r.id, "deployed-from")
                      && !isDocked(r.id, a, "deployed-from"))) return true;
      if (dbs.some(d => !absorbRepo && !isDocked(d, r.id, "deployed-from")
                     && !isDocked(r.id, d, "deployed-from"))) return true;
      return false;
    };
    REPOS.filter(r => !hidden.has(r.id) && !coalesced(r.id) && repoNeeded(r))
      .forEach(r => push(decorate({ ...r, disp: "repo", label: repoShortName(r), docked: dockedListOf(r.id) })));

    GROUPS.forEach(g => {
      const members = groupMembers.get(g).filter(m => !hidden.has(m.id) && !coalesced(m.id));
      if (!members.length) return;
      if (collapsed.has(g)) {
        const chips = [];
        /* H4: count only members whose effective state actually chip-folds the
           satellite — a released member's db renders standalone instead. */
        const absDbs = members.flatMap(m => (effAbsorbDb(m.id) && !coalesceActive("Database"))
          ? (dbsOfApp.get(m.id) || []).filter(db =>
              !hidden.has(db.id) && !coalesced(db.id) && !isDocked(m.id, db.id, "owns-db"))
          : []);
        if (absDbs.length) {
          const engines = [...new Set(absDbs.map(engineOf))];
          const one = engines.length === 1;             // uniform engine → named chip
          const lbl = one ? engineShort(absDbs[0]) : "db";
          chips.push({ kind: "db", text: absDbs.length > 1 ? `${absDbs.length}× ${lbl}` : lbl,
                       icon: one ? DB_ICON(engines[0]) : (ICONS.special.db || null) });
        }
        /* absorbed volumes roll up into one ×N chip on the super-card */
        const absVols = members.flatMap(m => (effAbsorbVol(m.id) && !coalesceActive("Volume"))
          ? (volsOfOwner.get(m.id) || []).filter(v =>
              !hidden.has(v.id) && !coalesced(v.id) && !isDocked(m.id, v.id, "owns-volume"))
          : []);
        if (absVols.length) chips.push(volAggChip(absVols));
        const repos = [...new Set(members
          .filter(m => effAbsorbRepo(m.id) && !coalesceActive("Repo")
            && !isDocked(m.id, (repoOfApp.get(m.id) || {}).id, "deployed-from"))
          .map(m => repoOfApp.get(m.id)).filter(r => r && !hidden.has(r.id) && !coalesced(r.id)))];
        repos.slice(0, 2).forEach(r => chips.push(repoChip(r)));
        if (repos.length > 2) chips.push({ kind: "repo", text: `+${repos.length - 2}`, icon: null });
        const nDock = members.reduce((a, m) => a + (edgeDock.get(m.id) ? edgeDock.get(m.id).size : 0), 0);
        if (nDock > 0) chips.push({ kind: "dock", text: `⊕ ${nDock}`, icon: null });
        push(decorate({ id: "group:" + g, kind: "Group", disp: "super", name: g, label: g,
                        group: g, count: members.length, members: members.map(m => m.id),
                        mixed: members.some(m => m.kind !== "App"), chips }));
      } else {
        members.slice().sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id)).forEach(a => {
          const chips = [];
          if (effAbsorbDb(a.id) && !coalesceActive("Database")) chips.push(...(dbsOfApp.get(a.id) || [])
            .filter(db => !hidden.has(db.id) && !coalesced(db.id) && !isDocked(a.id, db.id, "owns-db")).map(dbChip));
          if (effAbsorbVol(a.id) && !coalesceActive("Volume")) chips.push(...volChipsFor(a.id));
          if (effAbsorbZone(a.id)) chips.push(...zoneChipsFor(a.id));
          if (effAbsorbRepo(a.id) && !coalesceActive("Repo")) {
            const r = repoOfApp.get(a.id);
            if (r && !hidden.has(r.id) && !coalesced(r.id) && !isDocked(a.id, r.id, "deployed-from")) chips.push(repoChip(r));
          }
          const gc = gitopsChip(a);
          if (gc) chips.push(gc);
          const vc = vipChip(a);                          // LoadBalancer VIP
          if (vc) chips.push(vc);
          if (a.kind === "Cloud") {
            const pc = cloudChip(a);                      // internet-reachable flag
            if (pc) chips.push(pc);
          } else if (a.kind === "VM") {
            chips.push(vmChip(a));                        // Running / Stopped badge
          }
          push(decorate({ ...a, disp: dispOf(a), label: a.name, dgroup: g, chips, docked: dockedListOf(a.id) }));
        });
      }
    });

    DBS.forEach(d => {
      if (hidden.has(d.id) || coalesced(d.id)) return;
      /* H3: suppressed only when EVERY visible owner consumes it (chip or dock);
         one released owner keeps the db standalone so its edge stays reachable. */
      const owners = (ownersOfDb.get(d.id) || []).filter(o => !hidden.has(o));
      const consumedBy = o => effAbsorbDb(o)
        || isDocked(o, d.id, "owns-db") || isDocked(d.id, o, "owns-db");
      if (!hostsDock(d.id)
          && (owners.length
            ? owners.every(consumedBy)
            : (repoOfDb.has(d.id) && isDocked(repoOfDb.get(d.id).id, d.id, "deployed-from")))) return;
      const chips = [];
      if (effAbsorbVol(d.id) && !coalesceActive("Volume")) chips.push(...volChipsFor(d.id));   // db-owned PVCs
      if (absorbRepo && !coalesceActive("Repo")) {
        const r = repoOfDb.get(d.id);
        if (r && !hidden.has(r.id) && !coalesced(r.id) && !isDocked(d.id, r.id, "deployed-from")) chips.push(repoChip(r));
        const gc = gitopsChip(d);
        if (gc) chips.push(gc);
      }
      push(decorate({ ...d, disp: "db", label: d.name, chips, docked: dockedListOf(d.id) }));
    });

    /* Volumes (TALOS-gsgh.29) — satellite kind like Database: a Volume renders
       standalone ONLY when some visible owner releases it (isn't chip-folding
       or docking it), when it hosts docked mini-cards, or when it is an orphan
       with no owner to live on. Default (absorbVol=true) = pure chips. */
    VOLS.forEach(v => {
      if (hidden.has(v.id) || coalesced(v.id)) return;
      const owners = (ownersOfVol.get(v.id) || []).filter(o => !hidden.has(o));
      const consumedBy = o => effAbsorbVol(o)
        || isDocked(o, v.id, "owns-volume") || isDocked(v.id, o, "owns-volume");
      /* force-released (shared ≥2-owner) volumes ALWAYS render standalone, so the
         one shared node carries every consumer's incoming owns-volume edge. */
      if (!volReleased(v) && !hostsDock(v.id) && owners.length && owners.every(consumedBy)) return;
      const loc = (v.attrs && v.attrs.location) || "unplaced";
      push(decorate({ ...v, disp: "vol", label: volShortName(v), dgroup: "⬒ " + loc, chips: [], docked: dockedListOf(v.id) }));
    });

    /* Ingress zones (ingress rail) — satellite kind like Volume, but the edge is
       Zone → App so an app "owns" the chip (ingress dst). A Zone renders standalone
       when force-released (public), when some visible app releases it, when it
       hosts docked mini-cards, or when it is an orphan. The LAN zone stays absorbed
       by default (seed), so it never hairballs the baseline view. */
    ZONES.forEach(z => {
      if (hidden.has(z.id)) return;
      const apps = (appsOfZone.get(z.id) || []).filter(a => !hidden.has(a));
      const consumedBy = a => effAbsorbZone(a)
        || isDocked(a, z.id, "ingress") || isDocked(z.id, a, "ingress");
      if (!zoneReleased(z) && !hostsDock(z.id) && apps.length && apps.every(consumedBy)) return;
      push(decorate({ ...z, disp: "zone", label: z.name || String(z.id).replace(/^zone:/, ""),
                      chips: [], docked: dockedListOf(z.id) }));
    });

    /* coalesce rollups are nodes too — push them so their re-pointed edges resolve. */
    rollupNodes.forEach(r => push(decorate(r)));

    const remap = id => {
      if (coalesceRemap.has(id)) return coalesceRemap.get(id);   // member → its rollup
      const n = NODE_BY_ID.get(id);
      if (n && APPLIKE(n.kind)) {
        const g = displayGroup(n);
        if (collapsed.has(g)) return "group:" + g;
      }
      return id;
    };

    // Orient flow source→consumer: deployed-from arrives App→Repo; flip it.
    const agg = new Map();
    ALL_EDGES.forEach(e => {
      if (hidden.has(e.src) || hidden.has(e.dst)) return;   // dangling after a hide
      if (edgeConsumed(e)) return;                          // folded into a chip / docked mini-card
      let v, w;
      if (e.kind === "deployed-from") { v = remap(e.dst); w = remap(e.src); }
      else                            { v = remap(e.src); w = remap(e.dst); }
      if (v === w) return;
      if (!nodeById.has(v) || !nodeById.has(w)) return;     // endpoint absorbed off-canvas
      const key = v + "→" + w + "|" + e.kind;
      /* flow + netpol-diff facts ride along the aggregation (TALOS-gsgh.22/.25) */
      const fl = flowsOf(e), dr = droppedOf(e);
      const unp = e.kind === "talks-to" ? (pairDeclared(e.src, e.dst) ? 0 : 1) : 0;
      const dd  = e.kind === "netpol"   ? (pairObserved(e.src, e.dst) ? 0 : 1) : 0;
      if (agg.has(key)) {
        const a = agg.get(key);
        a.count++; a.flows += fl; a.dropped += dr; a.unprot += unp; a.dead += dd;
        return;
      }
      agg.set(key, { v, w, kind: e.kind, count: 1, key,
                     flows: fl, dropped: dr, unprot: unp, dead: dd });
    });

    return { nodes, nodeById, edges: [...agg.values()] };
  }

  /* ------------------------------- LAYOUT ---------------------------------- */
  /* Three fixed tiers. Middle tier = blocks (expanded cluster grids + collapsed
     super-cards) masonry-packed into N columns chosen for a landscape aspect. */
  /* spacing bumped with the larger cards (TALOS-gsgh.30) so the masonry stays
     airy — bigger gaps between cards, columns and tiers, same packing logic */
  const CARD_GAP_Y   = 16;    // vertical gap between cards in a grid column
  const GRID_GAP_X   = 32;    // horizontal gap between grid columns
  const CLUSTER_PAD  = 18;    // inner padding of a cluster box
  const CLUSTER_HEAD = 34;    // label strip height inside the box
  const BLOCK_GAP    = 48;    // vertical gap between stacked blocks
  const COL_GAP      = 160;   // gap between middle masonry columns
  const TIER_GAP     = 180;   // repos→apps and apps→dbs gap
  const ROWS_CAP     = 6;     // max card rows inside a cluster grid column

  function computeLayout(disp) {
    /* ---- middle blocks ---- */
    const blocks = [];
    GROUPS.forEach(gr => {
      if (collapsed.has(gr)) {
        const node = disp.nodeById.get("group:" + gr);
        if (!node) return;   // every member hidden
        blocks.push({ type: "super", group: gr, node, w: node.w, h: node.h });
      } else {
        const members = disp.nodes.filter(n => CARD_DISP.has(n.disp) && n.dgroup === gr);
        if (!members.length) return;   // every member hidden
        const count = members.length;
        const rows = Math.min(count, ROWS_CAP);
        const cols = Math.ceil(count / rows);
        const cardW = Math.max(...members.map(m => m.w));
        const cardH = Math.max(...members.map(m => m.h));
        const w = 2 * CLUSTER_PAD + cols * cardW + (cols - 1) * GRID_GAP_X;
        const h = CLUSTER_HEAD + CLUSTER_PAD + rows * cardH + (rows - 1) * CARD_GAP_Y + CLUSTER_PAD;
        blocks.push({ type: "cluster", group: gr, members, rows, cols, cardW, cardH, w, h, count });
      }
    });
    // In absorb mode any remaining database (orphan, repo docked as chip) joins
    // the wall as its own block instead of a one-card tier.
    if (absorbDb) {
      disp.nodes.filter(n => n.disp === "db")
        .forEach(n => blocks.push({ type: "super", group: null, node: n, w: n.w, h: n.h }));
    }
    /* coalesce App rollups sit in the middle masonry as standalone blocks (their
       re-pointed edges flow to repos/dbs on the side tiers). */
    disp.nodes.filter(n => n.disp === "roll" && n.rollTier === "mid")
      .forEach(n => blocks.push({ type: "super", group: null, node: n, w: n.w, h: n.h }));

    /* released volumes cluster by physical location (TALOS-gsgh): local-path
       volumes under their k8s node, NFS volumes under their backing store — each a
       labeled cluster box in the masonry, same machinery as an app group, so
       shared storage reads as "these apps share this node / this NFS export". */
    {
      const relVols = disp.nodes.filter(n => n.disp === "vol");
      const byLoc = new Map();
      relVols.forEach(v => {
        const loc = v.dgroup || "⬒ unplaced";
        if (!byLoc.has(loc)) byLoc.set(loc, []);
        byLoc.get(loc).push(v);
      });
      [...byLoc.entries()].sort((a, b) => a[0].localeCompare(b[0])).forEach(([loc, members]) => {
        const count = members.length;
        const rows = Math.min(count, ROWS_CAP);
        const cols = Math.ceil(count / rows);
        const cardW = Math.max(...members.map(m => m.w));
        const cardH = Math.max(...members.map(m => m.h));
        const w = 2 * CLUSTER_PAD + cols * cardW + (cols - 1) * GRID_GAP_X;
        const h = CLUSTER_HEAD + CLUSTER_PAD + rows * cardH + (rows - 1) * CARD_GAP_Y + CLUSTER_PAD;
        blocks.push({ type: "cluster", group: loc, members, rows, cols, cardW, cardH, w, h, count });
      });
    }

    /* ---- choose masonry column count for a ~1.8 landscape aspect ---- */
    /* left tier = repos + ingress-zone nodes (both SOURCES flowing into the middle
       apps); right tier = databases. Released volumes live in the masonry location
       clusters above, not a side tier. */
    const repoNodes = disp.nodes.filter(n => n.disp === "repo");
    const zoneNodes = disp.nodes.filter(n => n.disp === "zone");
    const leftRolls  = disp.nodes.filter(n => n.disp === "roll" && n.rollTier === "left");
    const rightRolls = disp.nodes.filter(n => n.disp === "roll" && n.rollTier === "right");
    const leftNodes = repoNodes.concat(zoneNodes).concat(leftRolls);
    const dbNodes   = absorbDb ? [] : disp.nodes.filter(n => n.disp === "db");
    const rightNodes = dbNodes.concat(rightRolls);
    const leftColW = leftNodes.length ? Math.max(...leftNodes.map(n => n.w)) : 0;
    const dbColW   = rightNodes.length ? Math.max(...rightNodes.map(n => n.w)) : 0;
    const { cols, height: midH } = packMasonry(blocks, {
      blockGap: BLOCK_GAP,
      columnGap: COL_GAP,
      leftWidth: leftColW ? leftColW + TIER_GAP : 0,
      rightWidth: dbColW ? TIER_GAP + dbColW : 0,
    });

    /* ---- place middle blocks ---- */
    const clusters = [];
    let x = leftColW ? leftColW + TIER_GAP : 0;
    cols.forEach(c => {
      let y = (midH - (c.h - BLOCK_GAP)) / 2;   // center shorter columns
      c.blocks.forEach(b => {
        b.x = x; b.y = y;                        // top-left of block
        if (b.type === "super") {
          b.node.x = x + b.node.w / 2;
          b.node.y = y + b.node.h / 2;
        } else {
          b.members.forEach((m, i) => {
            const col = Math.floor(i / b.rows), row = i % b.rows;
            m.x = x + CLUSTER_PAD + col * (b.cardW + GRID_GAP_X) + m.w / 2;
            m.y = y + CLUSTER_HEAD + CLUSTER_PAD + row * (b.cardH + CARD_GAP_Y) + m.h / 2;
          });
          clusters.push({ id: "cluster:" + b.group, group: b.group, count: b.count,
                          x: x + b.w / 2, y: y + b.h / 2, w: b.w, h: b.h });
        }
        y += b.h + BLOCK_GAP;
      });
      x += c.w + COL_GAP;
    });
    const dbX = x - COL_GAP + TIER_GAP;

    /* ---- side tiers: barycenter order, overlap-resolved, centered ---- */
    const targetsY = new Map();   // display node id -> y (for barycenter)
    disp.nodes.forEach(n => { if (n.x != null) targetsY.set(n.id, n.y); });

    function placeTier(items, cx, pad) {
      items.forEach(it => {
        const ys = [];
        disp.edges.forEach(e => {
          if (e.v === it.id && targetsY.has(e.w)) ys.push(targetsY.get(e.w));
          if (e.w === it.id && targetsY.has(e.v)) ys.push(targetsY.get(e.v));
        });
        it._bary = ys.length ? d3.mean(ys) : midH / 2;
      });
      items.sort((a, b) => a._bary - b._bary);
      // forward sweep: honor barycenter, prevent overlap
      let prevBottom = -Infinity;
      items.forEach(it => {
        it.y = Math.max(it._bary, prevBottom + pad + it.h / 2);
        prevBottom = it.y + it.h / 2;
      });
      // pull back up if the sweep pushed the stack past the canvas
      const over = prevBottom - midH;
      if (over > 0) {
        let nextTop = midH + Math.min(over, 80);
        for (let i = items.length - 1; i >= 0; i--) {
          const it = items[i];
          it.y = Math.min(it.y, nextTop - pad - it.h / 2);
          nextTop = it.y - it.h / 2;
        }
      }
      items.forEach(it => { it.x = cx; });
    }

    if (leftNodes.length)  placeTier(leftNodes, leftColW / 2, 18);
    if (rightNodes.length) placeTier(rightNodes, dbX + dbColW / 2, 14);

    return { clusters };
  }

  /* ------------------------------- SVG SETUP ------------------------------- */
  const svg = d3.select(byId("graph"));
  const initialViewBox = svg.attr("viewBox");
  const initialSvgStyle = svg.attr("style");
  const initialTabIndex = svg.attr("tabindex");
  if (mount && initialTabIndex == null) svg.attr("tabindex", 0);
  let W = mount ? Math.max(1, mount.clientWidth) : window.innerWidth;
  let H = mount ? Math.max(1, mount.clientHeight) : window.innerHeight;
  svg.attr("viewBox", [0, 0, W, H]);

  const defs = svg.append("defs");
  function glowFilter(id, blur) {
    const f = defs.append("filter").attr("id", shell.id(id))
      .attr("x", "-80%").attr("y", "-80%").attr("width", "260%").attr("height", "260%");
    f.append("feGaussianBlur").attr("in", "SourceGraphic").attr("stdDeviation", blur).attr("result", "b");
    const m = f.append("feMerge");
    m.append("feMergeNode").attr("in", "b");
    m.append("feMergeNode").attr("in", "SourceGraphic");
  }
  glowFilter("glow-sm", 1.6);
  glowFilter("glow-hub", 6);

  const hubGrad = defs.append("linearGradient").attr("id", shell.id("hub-grad"))
    .attr("x1", "0").attr("y1", "0").attr("x2", "0").attr("y2", "1");
  hubGrad.append("stop").attr("offset", "0%").attr("stop-color", "#3a2d0c");
  hubGrad.append("stop").attr("offset", "100%").attr("stop-color", "#1d1605");

  Object.entries(Object.assign({}, EDGE_COLOR, { dropped: "#f87171" }))
    .forEach(([kind, color]) => {
      defs.append("marker")
        .attr("id", shell.id("arrow-" + kind))
        .attr("viewBox", "0 -4 8 8").attr("refX", 7).attr("refY", 0)
        .attr("markerWidth", 6.5).attr("markerHeight", 6.5).attr("orient", "auto")
        .append("path").attr("d", "M0,-3.2L7,0L0,3.2").attr("fill", color).attr("fill-opacity", 0.85);
    });

  const root      = svg.append("g").attr("class", "viewport");
  const gClusters = root.append("g").attr("class", "clusters");
  const gLinks    = root.append("g").attr("class", "links");
  const gNodes    = root.append("g").attr("class", "nodes");
  const gLinkLabels = root.append("g").attr("class", "link-labels");   // ×N coalesce-status badges

  const zoom = trackMouseGesture(d3.zoom(), "zoom").extent(() => [[0, 0], [W, H]]).scaleExtent([0.06, 4]).on("zoom", ev => {
    if (signal.aborted) return;
    root.attr("transform", ev.transform);
    closeCtx();
  });
  svg.call(zoom);

  /* ------------------------------- RENDER ---------------------------------- */
  let layoutBBox = null;
  let neighborMap = new Map();
  let firstFit = true;

  function computeBBox(nodes, clusters) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const grow = (x0, y0, x1, y1) => {
      if (x0 < minX) minX = x0; if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1; if (y1 > maxY) maxY = y1;
    };
    nodes.forEach(n => grow(n.x - n.w / 2, n.y - n.h / 2, n.x + n.w / 2, n.y + n.h / 2));
    clusters.forEach(c => grow(c.x - c.w / 2, c.y - c.h / 2, c.x + c.w / 2, c.y + c.h / 2));
    return { minX, minY, maxX, maxY };
  }

  /* Manual drag/pin overrides: a pinned group shifts its whole block, then a
     pinned node position wins outright. */
  function applyManual(disp, clusters) {
    /* M1: re-clamp pinned coords into the fresh auto layout so a stale pin
       can't strand a node far outside the reshaped arrangement. */
    const bb = computeBBox(disp.nodes, clusters);
    const ok = isFinite(bb.minX);
    const pad = 60;
    const cx = v => ok ? Math.min(Math.max(v, bb.minX - pad), bb.maxX + pad) : v;
    const cy = v => ok ? Math.min(Math.max(v, bb.minY - pad), bb.maxY + pad) : v;
    clusters.forEach(c => {
      const m = manualGroupPos.get(c.group);
      if (!m) return;
      m.x = cx(m.x); m.y = cy(m.y);
      const dx = m.x - c.x, dy = m.y - c.y;
      c.x = m.x; c.y = m.y;
      disp.nodes.forEach(n => { if ((CARD_DISP.has(n.disp) || n.disp === "vol") && n.dgroup === c.group) { n.x += dx; n.y += dy; } });
    });
    disp.nodes.forEach(n => {
      const m = manualPos.get(n.id);
      if (m) { m.x = cx(m.x); m.y = cy(m.y); n.x = m.x; n.y = m.y; }
    });
  }

  function positionClusters(sel) {
    sel.select("rect.cluster-box")
      .attr("x", d => d.x - d.w / 2).attr("y", d => d.y - d.h / 2)
      .attr("width", d => d.w).attr("height", d => d.h)
      .attr("rx", 12);
    sel.select("text.cluster-label")
      .attr("x", d => d.x - d.w / 2 + 16).attr("y", d => d.y - d.h / 2 + 22);
    sel.select("text.cluster-count")
      .attr("x", d => d.x + d.w / 2 - 14).attr("y", d => d.y - d.h / 2 + 22);
  }

  /* Edges SNAP to the nearest point on each card's BORDER (TALOS-gsgh): the
     endpoint on a node is where the straight line toward the other node's center
     crosses that node's rectangle, and the bezier leaves/enters along that side's
     outward normal — so a line meets the closest side (L/R/T/B), not a fixed
     left→right Sankey. The target endpoint is nudged a few px out so the arrowhead
     tip sits just off the card. */
  function borderPoint(n, tx, ty) {
    const hw = n.w / 2, hh = n.h / 2;
    let dx = tx - n.x, dy = ty - n.y;
    if (dx === 0 && dy === 0) dx = 1;
    const sx = dx !== 0 ? hw / Math.abs(dx) : Infinity;
    const sy = dy !== 0 ? hh / Math.abs(dy) : Infinity;
    const s = Math.min(sx, sy);
    const side = sx < sy ? (dx > 0 ? "R" : "L") : (dy > 0 ? "B" : "T");
    return { x: n.x + dx * s, y: n.y + dy * s, side };
  }
  const SIDE_NORMAL = { R: [1, 0], L: [-1, 0], B: [0, 1], T: [0, -1] };
  function edgePath(e) {
    const s = lastDisp.nodeById.get(e.v), t = lastDisp.nodeById.get(e.w);
    const a = borderPoint(s, t.x, t.y);
    const b = borderPoint(t, s.x, s.y);
    const na = SIDE_NORMAL[a.side], nb = SIDE_NORMAL[b.side];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const k = Math.min(60, dist * 0.4);
    const x0 = a.x, y0 = a.y;
    // nudge the target endpoint out along its normal so the arrowhead clears the card
    const x1 = b.x + nb[0] * 6.5, y1 = b.y + nb[1] * 6.5;
    return `M${x0},${y0}C${x0 + na[0] * k},${y0 + na[1] * k} ${x1 + nb[0] * k},${y1 + nb[1] * k} ${x1},${y1}`;
  }

  /* Hubble-flow edge animation (TALOS-gsgh.22): every talks-to edge runs the
     sg-flow dash-offset march; speed scales with observed flow volume. Edges
     with dropped (blocked) flows pulse red on top — "actively blocked". */
  function flowAnim(d) {
    const dur = d.flows > 0 ? Math.max(0.4, 2.8 - Math.log1p(d.flows) * 0.26) : 2.2;
    return `sg-flow ${dur.toFixed(2)}s linear infinite`
      + (d.dropped > 0 ? ", sg-dropped-pulse 1.1s ease-in-out infinite" : "");
  }

  /* park each ×N edge label at its path's midpoint (recomputed from the live paths
     so it tracks drags/pans). */
  function positionLinkLabels() {
    const byKey = {};
    gLinks.selectAll("path.link").each(function (d) { byKey[d.key] = this; });
    gLinkLabels.selectAll("text.link-count").each(function (d) {
      const path = byKey[d.key];
      if (!path) return;
      const pt = path.getPointAtLength(path.getTotalLength() / 2);
      d3.select(this).attr("x", pt.x).attr("y", pt.y);
    });
  }
  function redrawPositions() {
    gNodes.selectAll("g.node").attr("transform", d => `translate(${d.x},${d.y})`);
    positionClusters(gClusters.selectAll("g.cluster"));
    gLinks.selectAll("path.link").attr("d", edgePath);
    positionLinkLabels();
  }

  function render({ fit = true } = {}) {
    const disp = buildDisplay();
    const { clusters } = computeLayout(disp);
    applyManual(disp, clusters);
    lastDisp = disp; lastClusters = clusters;
    layoutBBox = computeBBox(disp.nodes, clusters);

    /* ---- clusters ---- */
    const cl = gClusters.selectAll("g.cluster").data(clusters, d => d.id);
    cl.exit().remove();
    const clEnter = cl.enter().append("g").attr("class", "cluster")
      .on("contextmenu", onClusterContext)
      .call(clusterDrag);
    clEnter.append("rect").attr("class", "cluster-box")
      .on("click", (ev, d) => { toggleGroup(d.group); ev.stopPropagation(); });
    clEnter.append("text").attr("class", "cluster-label")
      .on("click", (ev, d) => { toggleGroup(d.group); ev.stopPropagation(); });
    clEnter.append("text").attr("class", "cluster-count");
    const clAll = clEnter.merge(cl);
    positionClusters(clAll);
    clAll.select("text.cluster-label").text(d => d.group);
    clAll.select("text.cluster-count").attr("text-anchor", "end").text(d => "× " + d.count);

    /* ---- edges (Sankey beziers: source right edge → target left edge) ---- */
    const ln = gLinks.selectAll("path.link").data(disp.edges, d => d.key);
    ln.exit().remove();
    ln.enter().append("path").attr("class", "link")
      .merge(ln)
      .attr("d", edgePath)
      .attr("stroke", d => (d.kind === "talks-to" && d.dropped > 0) ? "#f87171" : (EDGE_COLOR[d.kind] || "#888"))
      .attr("stroke-width", d => d.kind === "talks-to"
        ? (d.flows > 0 ? Math.min(6, 1.1 + Math.log1p(d.flows) * 0.55) : 1)
        : d.kind === "owns-db" ? (d.count > 1 ? Math.min(5, 1.7 + Math.log2(d.count)) : 1.7)
        : d.kind === "owns-volume" ? (d.count > 1 ? Math.min(4.5, 1.4 + Math.log2(d.count)) : 1.4)
        : d.kind === "ingress" ? (d.count > 1 ? Math.min(4, 1.4 + Math.log2(d.count)) : 1.4)
        : (d.count > 1 ? Math.min(4.5, 1 + Math.log2(d.count)) : 1))
      .attr("stroke-opacity", d => d.kind === "talks-to"
        ? (d.dropped > 0 ? 0.9 : d.flows > 0 ? Math.min(0.95, 0.35 + Math.log1p(d.flows) * 0.07) : 0.6)
        : d.kind === "owns-db" ? 0.55
        : d.kind === "owns-volume" ? 0.5
        : d.kind === "ingress" ? 0.5
        : (d.kind === "netpol" ? 0.6 : 0.28))
      /* both talks-to patterns share an 11px period so the sg-flow dash-offset
         animation (-22 = 2 periods) loops seamlessly at any speed;
         owns-volume is a fine emerald dot-trail — storage attachment, not flow */
      .attr("stroke-dasharray", d => d.kind === "netpol" ? "5 4"
        : d.kind === "owns-volume" ? "1.5 4"
        : d.kind === "ingress" ? "6 3"
        : (d.kind === "talks-to" ? (d.flows > 0 ? "4 7" : "3 8") : null))
      .classed("link-talks", d => d.kind === "talks-to")
      .classed("link-dropped", d => d.kind === "talks-to" && d.dropped > 0)
      .classed("diff-unprotected", d => netdiffOn && d.kind === "talks-to" && d.unprot > 0)
      .classed("diff-covered",     d => netdiffOn && d.kind === "talks-to" && d.unprot === 0)
      .classed("diff-dead",        d => netdiffOn && d.kind === "netpol"   && d.dead > 0)
      .classed("diff-live",        d => netdiffOn && d.kind === "netpol"   && d.dead === 0)
      .style("animation", d => d.kind === "talks-to" ? flowAnim(d) : null)
      .attr("marker-end", d => resourceUrl("arrow-" + (d.kind === "talks-to" && d.dropped > 0 ? "dropped" : d.kind)))
      .attr("filter", resourceUrl("glow-sm"));

    /* ×N coalesce-status labels: an edge that aggregates >1 underlying relationship
       (a coalesced / collapsed edge) gets a ×N at its midpoint, so the LINE itself
       shows the current coalescing status — not just the controls panel. */
    const multiEdges = disp.edges.filter(e => e.count > 1);
    const ll = gLinkLabels.selectAll("text.link-count").data(multiEdges, d => d.key);
    ll.exit().remove();
    ll.enter().append("text").attr("class", "link-count")
      .merge(ll)
      .text(d => "×" + d.count)
      .style("display", d => edgeOn[d.kind] ? null : "none");
    positionLinkLabels();

    /* ---- nodes ---- */
    const nd = gNodes.selectAll("g.node").data(disp.nodes, d => d.id);
    nd.exit().remove();
    const ndEnter = nd.enter().append("g")
      .attr("class", d => "node node-" + d.disp + (d.id === HUB_ID ? " node-hub" : ""))
      .on("mouseover", onHover).on("mousemove", moveTooltip).on("mouseout", onOut)
      .on("click", (ev, d) => {
        ev.stopPropagation();
        if (d.disp === "super") { toggleGroup(d.group); return; }
        if (d.disp === "roll") { setCoalesce(d.rollKind, null); return; }   // click a rollup → expand its kind
        openDetails(d.id);          // node-details right sidebar (TALOS-gsgh.19)
      })
      .on("contextmenu", onNodeContext)
      .call(nodeDrag);

    ndEnter.append("rect").attr("class", "node-box");
    ndEnter.each(function (d) {
      const g = d3.select(this);
      if (d.icon) {
        g.append("image").attr("class", "node-icon").attr("href", d.icon)
          .attr("preserveAspectRatio", "xMidYMid meet");
      } else {
        g.append("rect").attr("class", "node-mono-box");
        g.append("text").attr("class", "node-mono-letter");
      }
    });
    ndEnter.append("text").attr("class", "node-name");
    ndEnter.filter(d => !!d.sub).append("text").attr("class", "node-sub");
    ndEnter.filter(d => d.disp === "super" || d.disp === "roll").append("text").attr("class", "super-badge");
    /* coalesce rollups read as a STACK of merged cards: two kind-tinted ghost
       cards peek out behind the main box (frontend-design pass). Inserted first
       so they paint behind every other child of the node group. */
    ndEnter.filter(d => d.disp === "roll").each(function () {
      const g = d3.select(this);
      g.insert("rect", ":first-child").attr("class", "roll-ghost roll-ghost-2");
      g.insert("rect", ":first-child").attr("class", "roll-ghost roll-ghost-1");
    });

    const ndAll = ndEnter.merge(nd);
    ndAll.attr("transform", d => `translate(${d.x},${d.y})`);
    ndAll.select("rect.node-box")
      .attr("x", d => -d.w / 2).attr("y", d => -d.h / 2)
      .attr("width", d => d.w).attr("height", d => d.h)
      .attr("rx", d => d.disp === "super" || d.disp === "roll" ? 14 : (d.id === HUB_ID ? 14 : 8))
      .attr("fill", d => d.id === HUB_ID ? resourceUrl("hub-grad") : null)
      .style("stroke", d => d.disp === "roll" ? d.rollColor : null)
      .style("fill", d => d.disp === "roll" ? "rgba(14,18,32,0.92)" : null)
      .attr("filter", d => d.id === HUB_ID ? resourceUrl("glow-hub") : resourceUrl("glow-sm"));
    /* stacked-card ghosts: offset down-right behind the rollup, kind-tinted */
    ndAll.select("rect.roll-ghost-1").attr("x", d => -d.w / 2 + 9).attr("y", d => -d.h / 2 + 9)
      .attr("width", d => d.w).attr("height", d => d.h).attr("rx", 13).style("stroke", d => d.rollColor);
    ndAll.select("rect.roll-ghost-2").attr("x", d => -d.w / 2 + 5).attr("y", d => -d.h / 2 + 5)
      .attr("width", d => d.w).attr("height", d => d.h).attr("rx", 13).style("stroke", d => d.rollColor);

    const padL = d => d.id === HUB_ID ? 14 : (d.disp === "super" ? 12 : 10);
    const gap  = d => d.id === HUB_ID ? 11 : (d.disp === "super" ? 8 : 7);
    const extraHostH = d => (d.hostLines && d.hostLines.length > 1) ? (d.hostLines.length - 1) * 11 : 0;
    const hasHost = d => !!(d.hostLines && d.hostLines.length);
    // shift content up when chip rows dock below / extra host lines stack
    const dy = d => -((d.chipH || 0) / 2) - extraHostH(d) / 2
      - ((d.dockH || 0) / 2);
    ndAll.select("image.node-icon")
      .attr("x", d => -d.w / 2 + padL(d))
      .attr("y", d => -d.iconSz / 2 + dy(d))
      .attr("width", d => d.iconSz).attr("height", d => d.iconSz);
    ndAll.select("rect.node-mono-box")
      .attr("x", d => -d.w / 2 + padL(d)).attr("y", d => -d.iconSz / 2 + dy(d))
      .attr("width", d => d.iconSz).attr("height", d => d.iconSz).attr("rx", 4);
    ndAll.select("rect.node-mono-box")
      .style("stroke", d => d.disp === "roll" ? d.rollColor : null);
    ndAll.select("text.node-mono-letter")
      .attr("x", d => -d.w / 2 + padL(d) + d.iconSz / 2).attr("y", dy)
      .attr("dy", "0.34em")
      .style("fill", d => d.disp === "roll" ? d.rollColor : null)
      .text(d => d.glyph || (d.label || "?").charAt(0).toUpperCase());

    const textX = d => -d.w / 2 + padL(d) + d.iconSz + gap(d);
    ndAll.select("text.node-name")
      .attr("x", textX)
      .attr("y", d => dy(d) + (hasHost(d) ? -10 : (d.sub ? (d.id === HUB_ID ? -6 : -3.5) : 0)))
      .attr("dy", d => d.sub ? 0 : "0.34em")
      .text(d => d.label);
    ndAll.select("text.node-sub")
      .attr("x", textX)
      .attr("y", d => dy(d) + (hasHost(d) ? 2.5 : (d.id === HUB_ID ? 14 : 10.5)))
      .text(d => d.sub);
    /* ingress host list — one ⤷ line per host; public (non-.talos00) tinted */
    ndAll.each(function (d) {
      const sel = d3.select(this).selectAll("text.node-host")
        .data(d.hostLines || [], (h, i) => i + "|" + h.text);
      sel.exit().remove();
      sel.enter().append("text")
        .merge(sel)
        .attr("class", h => "node-host" + (h.pub ? " pub" : ""))
        .attr("x", textX(d))
        .attr("y", (h, i) => dy(d) + 15 + i * 11)
        .text(h => h.text);
    });
    ndAll.select("text.super-badge")
      .attr("x", d => d.w / 2 - 16)
      .attr("y", dy).attr("dy", "0.34em")
      .style("fill", d => d.disp === "roll" ? d.rollColor : null)
      .text(d => d.disp === "roll" ? "×" + d.count : d.count);

    /* ---- satellite chips docked on cards (absorb mode) ----
       chips lay out in wrapped rows (n.chipRows from decorate) so heavy
       multi-chip absorption stacks instead of clipping (TALOS-gsgh.30) */
    ndAll.each(function (d) {
      const flat = [];
      const rows = d.chipRows || (d.chips && d.chips.length ? [d.chips] : []);
      rows.forEach((row, ri) => {
        let cx = -d.w / 2 + 10;
        row.forEach(c => { flat.push({ c, x: cx, row: ri }); cx += chipWidth(c) + 6; });
      });
      const sel = d3.select(this).selectAll("g.chip")
        .data(flat, (f, i) => i + "|" + f.c.kind + "|" + f.c.text);
      sel.exit().remove();
      const en = sel.enter().append("g").attr("class", f => "chip chip-" + f.c.kind);
      en.append("rect").attr("class", "chip-box");
      en.filter(f => !!f.c.icon).append("image").attr("class", "chip-icon")
        .attr("href", f => f.c.icon).attr("preserveAspectRatio", "xMidYMid meet");
      en.append("text").attr("class", "chip-text");
      const all = en.merge(sel);
      const topY = d.h / 2 - (d.chipH || 0) + 2;   // top of the chip block
      all.each(function (f) {
        const w = chipWidth(f.c);
        const gch = d3.select(this)
          .attr("transform", `translate(${f.x},${topY + f.row * CHIP_ROW_H})`);
        gch.select("rect.chip-box").attr("x", 0).attr("y", 0).attr("width", w).attr("height", 17).attr("rx", 8.5);
        gch.select("image.chip-icon").attr("x", 6).attr("y", 2.5).attr("width", 12).attr("height", 12);
        gch.select("text.chip-text").attr("x", f.c.icon ? 21 : 7).attr("y", 12).text(f.c.text);
      });
    });

    /* ---- docked neighbor mini-cards (absorb-edge) ---- */
    ndAll.each(function (d) {
      const sel = d3.select(this).selectAll("g.dock-card")
        .data(d.docked || [], dk => dk.nbrId + "|" + dk.kind);
      sel.exit().remove();
      const en = sel.enter().append("g")
        .attr("class", dk => "dock-card dock-" + String(dk.nkind || "").toLowerCase());
      en.append("rect").attr("class", "dock-box");
      en.filter(dk => !!dk.icon).append("image").attr("class", "dock-icon")
        .attr("href", dk => dk.icon).attr("preserveAspectRatio", "xMidYMid meet");
      en.append("text").attr("class", "dock-name");
      en.append("text").attr("class", "dock-sub");
      en.append("text").attr("class", "dock-x").text("✕")
        .on("click", (ev, dk) => { ev.stopPropagation(); releaseDock(d.id, dk.nbrId, dk.kind); });
      const dockH = d.dockH || 0;
      const baseY = d.h / 2 - (d.chipH || 0) - dockH + 4;
      const all = en.merge(sel);
      all.attr("transform", (dk, i) => `translate(${-d.w / 2 + 10},${baseY + i * 30})`);
      all.select("rect.dock-box").attr("x", 0).attr("y", 0)
        .attr("width", d.w - 20).attr("height", 26).attr("rx", 6);
      all.select("image.dock-icon").attr("x", 6).attr("y", 6).attr("width", 14).attr("height", 14);
      all.select("text.dock-name").attr("x", dk => dk.icon ? 26 : 8).attr("y", 11.5).text(dk => dk.name);
      all.select("text.dock-sub").attr("x", dk => dk.icon ? 26 : 8).attr("y", 21.5).text(dk => dk.sub);
      all.select("text.dock-x").attr("x", d.w - 20 - 13).attr("y", 17);
    });

    /* hover neighbor map */
    neighborMap = new Map();
    disp.edges.forEach(e => {
      if (!neighborMap.has(e.v)) neighborMap.set(e.v, new Set());
      if (!neighborMap.has(e.w)) neighborMap.set(e.w, new Set());
      neighborMap.get(e.v).add(e.w);
      neighborMap.get(e.w).add(e.v);
    });

    updateEdgeVisibility();
    updateDetailsSelection();     // keep the selected-node ring across re-renders
    paintStatusBadges();          // live-status layer rides on top, no relayout
    applyIncidentClasses();
    applyBlastClasses();
    applyExposureClasses();       // exposure-tier overlay (TALOS-gsgh.26)
    scheduleHashUpdate();         // deep link mirrors the current state
    if (fit) zoomToFit(firstFit ? 0 : 600);
    firstFit = false;
  }

  /* ------------------------------ ZOOM-TO-FIT ------------------------------ */
  function zoomToFit(duration = 600) {
    if (lastDisp) layoutBBox = computeBBox(lastDisp.nodes, lastClusters || []);
    if (!layoutBBox) return;
    const { minX, minY, maxX, maxY } = layoutBBox;
    const width = maxX - minX, height = maxY - minY;
    if (width <= 0 || height <= 0) return;
    const clean = modeRoot.classList.contains("clean");
    const details = !clean && modeRoot.classList.contains("details-open");
    // leave room for the controls panel (+ the details rail when it is open)
    const padL = mount ? Math.min(56, W * 0.12) : 56;
    const reserved = clean ? 56 : (details ? 580 : 270);
    const padR = mount ? Math.min(reserved, W * 0.35) : reserved;
    const padY = mount ? Math.min(50, H * 0.2) : 50;
    const k = Math.min((W - padL - padR) / width, (H - padY * 2) / height, 1.5);
    const tx = padL + (W - padL - padR - width * k) / 2 - minX * k;
    const ty = (H - height * k) / 2 - minY * k;
    svg.transition().duration(duration)
      .call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
  }

  /* ------------------------------ INTERACTIONS ----------------------------- */
  function toggleGroup(gr) {
    if (!GROUPS.includes(gr)) return;   // volume-location clusters are not collapsible
    if (collapsed.has(gr)) collapsed.delete(gr); else collapsed.add(gr);
    render({ fit: true });
  }

  function collapseAllGroups() { GROUPS.forEach(g => collapsed.add(g)); render({ fit: true }); }
  function expandAllGroups() { collapsed.clear(); render({ fit: true }); }
  bindControl("#btn-collapse", "click", collapseAllGroups);
  bindControl("#btn-expand", "click", expandAllGroups);

  /* Grouping-dimension toggle: group (gethomepage) ⇄ node (physical Talos node).
     The cluster labels change meaning, so per-label state (collapse set, pinned
     cluster centers) is reset; everything else (hidden, absorb, docks, edges)
     carries over untouched. */
  function syncGroupingToggle() {
    const g = byId("seg-group");
    const n = byId("seg-node");
    if (!g || !n) return;
    const nodeMode = groupingMode === "node";
    g.classList.toggle("active", !nodeMode);
    n.classList.toggle("active", nodeMode);
    g.setAttribute("aria-checked", String(!nodeMode));
    n.setAttribute("aria-checked", String(nodeMode));
  }
  function setGroupingMode(mode) {
    mode = mode === "node" ? "node" : "group";
    if (mode === groupingMode) return;
    groupingMode = mode;
    collapsed.clear();
    manualGroupPos.clear();
    rebuildGroups();
    syncGroupingToggle();
    render({ fit: true });
    toast(`clustering by <b>${mode === "node" ? "physical node" : "group"}</b>`);
  }
  bindControl("#seg-group", "click", () => setGroupingMode("group"));
  bindControl("#seg-node", "click", () => setGroupingMode("node"));
  bindControl("#btn-reset", "click", () => zoomToFit(500));
  bindControl("#chk-clean", "change", function () { modeRoot.classList.toggle("clean", this.checked); });

  /* absorb toggle drives all satellite kinds (db + repo + vol when the graph
     carries volumes); the split-button menus can drive one each. Volumes boot
     absorbed while db/repo boot released, so the checkbox can start mixed. */
  function syncAbsorbCheckbox() {
    const chk = byId("chk-absorb");
    const states = [absorbDb, absorbRepo,
      ...(VOLS.length ? [absorbVol && !forceReleaseVol.size] : []),
      ...(ZONES.length ? [absorbZone && !forceReleaseZone.size] : [])];
    chk.checked = states.every(Boolean);
    chk.indeterminate = !states.every(Boolean) && states.some(Boolean);
  }
  function setAbsorb(part) {
    if (part.db != null) { absorbDb = part.db; absorbXorDb.clear(); }
    if (part.repo != null) { absorbRepo = part.repo; absorbXorRepo.clear(); }
    if (part.vol != null) { absorbVol = part.vol; absorbXorVol.clear(); if (part.vol) forceReleaseVol.clear(); }
    if (part.zone != null) { absorbZone = part.zone; absorbXorZone.clear(); if (part.zone) forceReleaseZone.clear(); }
    syncAbsorbCheckbox();
    render({ fit: true });
  }
  bindControl("#chk-absorb", "change", function () {
    absorbDb = absorbRepo = absorbVol = absorbZone = this.checked;
    absorbXorDb.clear();
    absorbXorRepo.clear();
    absorbXorVol.clear();
    absorbXorZone.clear();
    if (this.checked) { forceReleaseVol.clear(); forceReleaseZone.clear(); }
    syncAbsorbCheckbox();
    render({ fit: true });
  });
  syncAbsorbCheckbox();   // volumes boot absorbed → reflect the mixed state

  /* ----------------------- MANUAL DRAG + RESET LAYOUT ----------------------- */
  const nodeDrag = trackMouseGesture(d3.drag(), "drag")
    .on("start", function () {
      closeCtx();
      tooltip.classed("show", false);
      d3.select(this).raise();
    })
    .on("drag", function (ev, d) {
      d.x = ev.x; d.y = ev.y;
      manualPos.set(d.id, { x: d.x, y: d.y });        // dragging pins it
      d3.select(this).attr("transform", `translate(${d.x},${d.y})`);
      gLinks.selectAll("path.link").attr("d", edgePath);
    });

  const clusterDrag = trackMouseGesture(d3.drag(), "drag")
    .on("start", function () { closeCtx(); tooltip.classed("show", false); })
    .on("drag", function (ev, d) {
      const dx = ev.x - d.x, dyv = ev.y - d.y;
      d.x = ev.x; d.y = ev.y;
      manualGroupPos.set(d.group, { x: d.x, y: d.y });
      (lastDisp ? lastDisp.nodes : []).forEach(n => {
        if ((CARD_DISP.has(n.disp) || n.disp === "vol") && n.dgroup === d.group) {
          n.x += dx; n.y += dyv;
          if (manualPos.has(n.id)) manualPos.set(n.id, { x: n.x, y: n.y });
        }
      });
      redrawPositions();
    });

  function resetLayout() { manualPos.clear(); manualGroupPos.clear(); render({ fit: true }); }
  bindControl("#btn-reset-layout", "click", resetLayout);

  function togglePin(d) {
    if (manualPos.has(d.id)) { manualPos.delete(d.id); render({ fit: false }); }
    else manualPos.set(d.id, { x: d.x, y: d.y });
  }
  function toggleGroupPin(group, cluster) {
    if (manualGroupPos.has(group)) { manualGroupPos.delete(group); render({ fit: false }); }
    else if (cluster) manualGroupPos.set(group, { x: cluster.x, y: cluster.y });
  }
  function setEffAbsorb(id, kind, val) {
    const xor = kind === "db" ? absorbXorDb : kind === "vol" ? absorbXorVol
      : kind === "zone" ? absorbXorZone : absorbXorRepo;
    const glob = kind === "db" ? absorbDb : kind === "vol" ? absorbVol
      : kind === "zone" ? absorbZone : absorbRepo;
    if (glob === val) xor.delete(id); else xor.add(id);
  }
  function absorbSatellites(id, kinds) {
    kinds.forEach(k => setEffAbsorb(id, k, true));
    /* clear the per-satellite force-release override so absorb actually folds the
       shared volume / public zone back into this owner's chip. */
    if (kinds.includes("vol")) (volsOfOwner.get(id) || []).forEach(v => forceReleaseVol.delete(v.id));
    if (kinds.includes("zone")) (zonesOfApp.get(id) || []).forEach(z => forceReleaseZone.delete(z.id));
    syncAbsorbCheckbox();
    render({ fit: false });
  }
  function releaseSatellites(id, kinds) {
    kinds.forEach(k => setEffAbsorb(id, k, false));
    if (kinds.includes("vol")) (volsOfOwner.get(id) || []).forEach(v => forceReleaseVol.add(v.id));
    if (kinds.includes("zone")) (zonesOfApp.get(id) || []).forEach(z => forceReleaseZone.add(z.id));
    syncAbsorbCheckbox();
    render({ fit: false });
  }

  /* ----------------------------- EDGE TOGGLES ------------------------------ */
  const edgeOn = { "deployed-from": true, "owns-db": true, "owns-volume": true, "ingress": true,
                   /* connectivity edges (TALOS-gsgh.7) DEFAULT OFF — they would
                      otherwise turn the baseline view into a hairball */
                   "netpol": false, "talks-to": false };
  /* netpol-diff mode (TALOS-gsgh.25): declared (netpol) vs observed (talks-to)
     set difference — amber = observed but unprotected, dim = dead policy. */
  let netdiffOn = false;
  function netdiffCounts() {
    let unprot = 0, covered = 0, dead = 0;
    ALL_EDGES.forEach(e => {
      if (e.kind === "talks-to") {
        if (pairDeclared(e.src, e.dst)) covered++;
        else unprot++;
      } else if (e.kind === "netpol" && !pairObserved(e.src, e.dst)) dead++;
    });
    return { unprot, covered, dead };
  }
  function syncNetdiffToggle() {
    const box = byId("chk-netdiff");
    if (box) box.checked = netdiffOn;
  }
  function setNetdiff(on) {
    if (on && (!DECLARED_PAIRS.size || !OBSERVED_PAIRS.size)) {
      toast("netpol diff needs both <b>netpol</b> and <b>talks-to</b> edges in the graph");
      netdiffOn = false;
      syncNetdiffToggle();
      return;
    }
    netdiffOn = on;
    syncNetdiffToggle();
    if (on) {
      setEdge("netpol", true);                 // the diff needs both kinds visible
      setEdge("talks-to", true);
      const c = netdiffCounts();
      toast(`netpol diff — <b>${c.unprot}</b> unprotected · <b>${c.covered}</b> covered · <b>${c.dead}</b> dead ${c.dead === 1 ? "policy" : "policies"}`);
    }
    render({ fit: false });
  }
  /* talks-to + netpol toggles are injected here rather than in index.html (which
     is owned elsewhere). They reuse the SAME data-edge checkbox contract as the
     built-in toggles, start UNCHECKED (matching edgeOn above), and are picked up
     by the shared change handler below. */
  (function injectConnectivityToggles() {
    const ref = query('#controls input[data-edge="owns-db"]');
    const host = ref && ref.closest(".panel-section");
    if (!host) return;
    const mk = (kind, color, label) => {
      const l = document.createElement("label");
      l.className = "toggle";
      l.innerHTML =
        `<input type="checkbox" data-edge="${kind}" />` +
        `<span class="swatch" style="background-image:repeating-linear-gradient(90deg,${color} 0 4px,transparent 4px 7px)"></span>` +
        label;
      host.appendChild(l);
      injectedElements.add(l);
    };
    /* owns-volume toggle (TALOS-gsgh.29) — only when the graph carries Volume
       nodes; starts CHECKED (volumes default to chips, so the toggle only
       matters once a volume is released to a standalone node). */
    if (VOLS.length) {
      const l = document.createElement("label");
      l.className = "toggle";
      l.title = "App/Database → Volume storage-attachment edges (drawn only for released / standalone volumes)";
      l.innerHTML =
        `<input type="checkbox" data-edge="owns-volume" checked />` +
        `<span class="swatch sw-ownsvol"></span>owns-volume`;
      host.appendChild(l);
      injectedElements.add(l);
    }
    /* ingress toggle (TALOS-gsgh) — only when the graph carries Zone nodes; starts
       CHECKED (ingress edges draw for released / standalone zones). */
    if (ZONES.length) {
      const l = document.createElement("label");
      l.className = "toggle";
      l.title = "DNS Zone → App ingress edges (drawn for released / standalone zones)";
      l.innerHTML =
        `<input type="checkbox" data-edge="ingress" checked />` +
        `<span class="swatch" style="background-image:repeating-linear-gradient(90deg,${EDGE_COLOR["ingress"]} 0 6px,transparent 6px 9px)"></span>ingress`;
      host.appendChild(l);
      injectedElements.add(l);
    }
    mk("netpol", EDGE_COLOR["netpol"], "netpol (declared)");
    mk("talks-to", EDGE_COLOR["talks-to"], "talks-to (observed)");
    /* netpol-diff toggle (TALOS-gsgh.25) — only offered when the graph carries
       at least one of the two connectivity kinds; needs BOTH to actually run. */
    if (DECLARED_PAIRS.size || OBSERVED_PAIRS.size) {
      const l = document.createElement("label");
      l.className = "toggle";
      l.title = "set difference: amber = observed flow with no netpol (unprotected) · dim = netpol with no observed flow (dead policy)";
      l.innerHTML =
        `<input type="checkbox" id="${shell.id("chk-netdiff")}" />` +
        `<span class="swatch sw-netdiff"></span>netpol ⇄ observed diff`;
      host.appendChild(l);
      injectedElements.add(l);
      l.querySelector("input").addEventListener("change", function () { setNetdiff(this.checked); });
    }
    /* the sg-flow / sg-dropped-pulse keyframes live in style.css; per-edge
       animation speed is set inline from attrs.flows in render() */
  })();

  /* ── homelab-hub toggle (TALOS-gsgh): the talos-homelab Flux hub is hidden by
     default (universal deployed-from target); this brings it back. */
  (function injectHubToggle() {
    if (!HUB_ID) return;
    const ref = query('#controls input[data-edge="owns-db"]');
    const host = ref && ref.closest(".panel-section");
    if (!host) return;
    const l = document.createElement("label");
    l.className = "toggle";
    l.title = "show the talos-homelab Flux hub (hidden by default — a deployed-from target of ~every app)";
    l.innerHTML = `<input type="checkbox" id="${shell.id("chk-hub")}" />` +
      `<span class="swatch" style="background:${KIND_COLOR.Repo}"></span>homelab hub`;
    host.appendChild(l);
    injectedElements.add(l);
    l.querySelector("input").addEventListener("change", function () {
      if (this.checked) hidden.delete(HUB_ID); else hidden.add(HUB_ID);
      updateHiddenUI();
      render({ fit: true });
    });
  })();

  /* ── coalesce controls (TALOS-gsgh): one dropdown per node KIND present, each
     AUTO-POPULATED from availableAxes(kind) — the discovered categorical fields +
     their resulting group counts. Picking an axis rolls that kind up; "none"
     expands it. Mirrors the right-click "coalesce <Kind> by →" submenu. */
  function syncCoalesceUI() {
    queryAll('#controls select[data-coalesce]').forEach(sel => {
      const kind = sel.getAttribute("data-coalesce");
      sel.value = coalesceAxis.get(kind) || "";
      const row = sel.closest(".coalesce-row");
      if (row) row.classList.toggle("is-active", coalesceActive(kind));   // light the row in the kind color
    });
  }
  (function injectCoalesceControls() {
    const panel = byId("controls");
    if (!panel) return;
    const kinds = COALESCE_KINDS.filter(k =>
      ALL_NODES.filter(n => n.kind === k).length >= 2 && availableAxes(k).length);
    if (!kinds.length) return;
    const sec = document.createElement("div");
    sec.className = "panel-section";
    const label = document.createElement("div");
    label.className = "panel-label";
    label.textContent = "coalesce";
    sec.appendChild(label);
    kinds.forEach(k => {
      const row = document.createElement("label");
      row.className = "coalesce-row";
      const opts = ['<option value="">none</option>']
        .concat(availableAxes(k).map(a => `<option value="${a.field}">${a.field} (${a.count})</option>`))
        .join("");
      row.style.setProperty("--k", KIND_COLOR[k] || "#9fb0c7");   // kind color drives the active glow
      row.innerHTML =
        `<span class="coalesce-kind">${k}</span>` +
        `<select class="view-select coalesce-sel" data-coalesce="${k}">${opts}</select>`;
      sec.appendChild(row);
    });
    panel.appendChild(sec);
    injectedElements.add(sec);
    sec.querySelectorAll('select[data-coalesce]').forEach(sel => {
      sel.addEventListener("change", function () {
        setCoalesce(this.getAttribute("data-coalesce"), this.value || null);
      });
    });
  })();

  function updateEdgeVisibility() {
    gLinks.selectAll("path.link").style("display", d => edgeOn[d.kind] ? null : "none");
    gLinkLabels.selectAll("text.link-count").style("display", d => edgeOn[d.kind] ? null : "none");
    scheduleHashUpdate();      // edge toggles are part of the deep link
  }
  bindControl('#controls input[data-edge]', "change", function () {
    edgeOn[this.getAttribute("data-edge")] = this.checked;
    updateEdgeVisibility();
  });
  function setEdge(kind, on) {
    edgeOn[kind] = on;
    const box = query(`#controls input[data-edge="${kind}"]`);
    if (box) box.checked = on;
    updateEdgeVisibility();
  }

  /* ---------------------- SPLIT-BUTTON DROPDOWN MENUS ----------------------- */
  function openDropdown(anchor, build) {
    closeCtx();
    build(ctxMenu);
    ctxMenu.hidden = false;
    const r = anchor.getBoundingClientRect(), origin = viewportOrigin();
    const mw = ctxMenu.offsetWidth;
    let x = Math.min(r.right - origin.left - mw, W - mw - 8); if (x < 8) x = 8;
    ctxMenu.style.left = x + "px";
    ctxMenu.style.top = (r.bottom - origin.top + 6) + "px";
  }
  /* Unified fold ⇄ unfold menu — ONE dropdown (collapse + expand merged). Every
     row shows the CURRENT state and toggles it: a kind reads "⊟ … → chips" when
     expanded (click folds) and "⊞ … ← cards" when absorbed (click unfolds); each
     group toggles ⊟/⊞; each edge kind toggles ✓/blank. Rebuilt on open, so the
     glyphs always reflect live state. */
  function buildViewMenu(menu) {
    menu.appendChild(ctxHead("fold ⇄ unfold"));
    const anyOpen = GROUPS.some(g => !collapsed.has(g));
    menu.appendChild(ctxItem(anyOpen ? "⊟ collapse all groups" : "⊞ expand all groups", null,
      anyOpen ? collapseAllGroups : expandAllGroups));
    const foldRow = (label, absorbed, part) => menu.appendChild(ctxItem(
      (absorbed ? "⊞ " : "⊟ ") + label + (absorbed ? " ← cards" : " → chips"), null,
      () => setAbsorb(part)));
    foldRow("databases", absorbDb, { db: !absorbDb });
    foldRow("repos", absorbRepo, { repo: !absorbRepo });
    if (VOLS.length) foldRow("volumes", absorbVol, { vol: !absorbVol });
    if (ZONES.length) foldRow("ingress zones", absorbZone, { zone: !absorbZone });

    const groups = GROUPS.slice().sort();
    if (groups.length) {
      menu.appendChild(ctxHead("groups"));
      groups.forEach(g => {
        const c = collapsed.has(g);
        menu.appendChild(ctxItem(`${c ? "⊞" : "⊟"} ${escHtml(g)}`, null,
          () => { if (c) collapsed.delete(g); else collapsed.add(g); render({ fit: true }); }));
      });
    }

    menu.appendChild(ctxHead("edges"));
    const edgeRow = (kind, label) => menu.appendChild(ctxItem(
      (edgeOn[kind] ? "✓ " : "   ") + label, null, () => setEdge(kind, !edgeOn[kind])));
    edgeRow("deployed-from", "deployed-from");
    edgeRow("owns-db", "owns-db");
    if (VOLS.length) edgeRow("owns-volume", "owns-volume");
    if (ZONES.length) edgeRow("ingress", "ingress");
    edgeRow("netpol", "netpol");
    edgeRow("talks-to", "talks-to");
  }
  /* coalesce submenu — the SAME auto-discovered axes as the controls dropdown. */
  function buildCoalesceMenu(menu, kind) {
    availableAxes(kind).forEach(a => {
      const active = coalesceAxis.get(kind) === a.field;
      menu.appendChild(ctxItem(`${active ? "✓ " : ""}by ${a.field} (${a.count})`, null,
        () => setCoalesce(kind, a.field)));
    });
    if (coalesceActive(kind)) {
      menu.appendChild(ctxSep());
      menu.appendChild(ctxItem(`expand ${kind}`, null, () => setCoalesce(kind, null)));
    }
  }
  const coalesceKindOf = d => d.disp === "roll" ? d.rollKind
    : CARD_DISP.has(d.disp) ? d.kind
    : d.disp === "db" ? "Database"
    : d.disp === "vol" ? "Volume"
    : d.disp === "repo" ? "Repo" : null;

  bindControl("#btn-view-menu", "click", function (ev) {
    ev.stopPropagation();
    if (!ctxMenu.hidden) { closeCtx(); return; }
    openDropdown(this, buildViewMenu);
  });

  /* ----------------------- HIDE NODES / CONTEXT MENU ------------------------ */
  const ctxMenu = byId("ctxmenu");
  const ctxSub = byId("ctxsub");

  function closeCtxSub() {
    if (!ctxSub.hidden) { ctxSub.hidden = true; ctxSub.innerHTML = ""; }
  }
  function closeCtx() {
    closeCtxSub();
    if (!ctxMenu.hidden) { ctxMenu.hidden = true; ctxMenu.innerHTML = ""; }
  }

  /* a ctx item that opens a flyout submenu next to itself instead of acting */
  function ctxSubItem(html, build) {
    const b = document.createElement("button");
    b.className = "ctx-item sub";
    b.innerHTML = html;
    b.addEventListener("click", ev => {
      ev.stopPropagation();
      if (!ctxSub.hidden) { closeCtxSub(); return; }
      ctxSub.innerHTML = "";
      build(ctxSub);
      ctxSub.hidden = false;
      const r = b.getBoundingClientRect(), origin = viewportOrigin();
      const sw = ctxSub.offsetWidth, sh = ctxSub.offsetHeight;
      let x = r.right - origin.left + 4; if (x + sw > W - 8) x = Math.max(8, r.left - origin.left - sw - 4);
      let y = r.top - origin.top; if (y + sh > H - 8) y = Math.max(8, H - sh - 8);
      ctxSub.style.left = x + "px";
      ctxSub.style.top = y + "px";
    });
    return b;
  }
  function ctxSubAction(html, act) {
    const b = document.createElement("button");
    b.className = "ctx-item";
    b.innerHTML = html;
    b.addEventListener("click", ev => { ev.stopPropagation(); closeCtx(); act(); });
    return b;
  }
  /* flyout content: this node's edges, dockable / releasable per edge */
  function buildAbsorbEdgeMenu(menu, d) {
    menu.appendChild(ctxHead("absorb edge → mini-card"));
    ALL_EDGES.filter(e => (e.src === d.id || e.dst === d.id)
        && !hidden.has(e.src) && !hidden.has(e.dst))
      .forEach(e => {
        const nbrId = e.src === d.id ? e.dst : e.src;
        const nbr = NODE_BY_ID.get(nbrId);
        const nm = escHtml(nbr.kind === "Repo" ? repoShortName(nbr) : (nbr.name || nbr.id));
        if (isDocked(d.id, nbrId, e.kind)) {
          menu.appendChild(ctxSubAction(`✕ release <b>${nm}</b> · ${e.kind}`,
            () => releaseDock(d.id, nbrId, e.kind)));
        } else if (isDocked(nbrId, d.id, e.kind)) {
          menu.appendChild(ctxSubAction(`✕ undock from <b>${nm}</b> · ${e.kind}`,
            () => releaseDock(nbrId, d.id, e.kind)));
        } else {
          menu.appendChild(ctxSubAction(`⊕ <b>${nm}</b> · ${e.kind}`,
            () => dockEdge(d.id, nbrId, e.kind)));
        }
      });
  }

  function ctxItem(html, cls, act) {
    const b = document.createElement("button");
    b.className = "ctx-item" + (cls ? " " + cls : "");
    b.innerHTML = html;
    b.addEventListener("click", ev => { ev.stopPropagation(); closeCtx(); act(); });
    return b;
  }
  const escHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  function ctxSep() { const d = document.createElement("div"); d.className = "ctx-sep"; return d; }
  function ctxHead(label) { const d = document.createElement("div"); d.className = "ctx-head"; d.textContent = label; return d; }
  function placeCtx(cx, cy) {
    ctxMenu.hidden = false;
    const origin = viewportOrigin();
    cx -= origin.left; cy -= origin.top;
    const mw = ctxMenu.offsetWidth, mh = ctxMenu.offsetHeight;
    let x = cx + 2, y = cy + 2;
    if (x + mw > W - 8) x = Math.max(8, cx - mw - 2);
    if (y + mh > H - 8) y = Math.max(8, cy - mh - 2);
    x = Math.min(Math.max(8, x), Math.max(8, W - mw - 8));   // always on-screen
    y = Math.min(Math.max(8, y), Math.max(8, H - mh - 8));
    ctxMenu.style.left = x + "px";
    ctxMenu.style.top = y + "px";
  }

  function onNodeContext(ev, d) {
    ev.preventDefault();
    ev.stopPropagation();
    closeCtx();
    tooltip.classed("show", false);
    if (d.disp === "super") {
      ctxMenu.appendChild(ctxItem(`expand group <b>${escHtml(d.label)}</b>`, null, () => toggleGroup(d.group)));
      ctxMenu.appendChild(ctxItem(manualPos.has(d.id) ? "unpin position" : "pin position", null, () => togglePin(d)));
      ctxMenu.appendChild(ctxSep());
      ctxMenu.appendChild(ctxItem(`isolate group <b>${escHtml(d.label)}</b>`, null, () => isolateGroup(d.group)));
      ctxMenu.appendChild(ctxItem("hide other groups", "danger", () => hideOtherGroups(d.group)));
      ctxMenu.appendChild(ctxItem(`hide group <b>${escHtml(d.label)}</b>`, "danger", () => hideIds(d.members)));
    } else {
      const hosts = CARD_DISP.has(d.disp) ? hostsOf(d) : [];
      if (hosts.length) {
        ctxMenu.appendChild(ctxItem(`open <b>${escHtml(hosts[0])}</b> ↗`, null,
          () => window.open("http://" + hosts[0], "_blank")));
        ctxMenu.appendChild(ctxItem("copy host", null,
          () => navigator.clipboard && navigator.clipboard.writeText(hosts[0])));
        ctxMenu.appendChild(ctxSep());
      }
      ctxMenu.appendChild(ctxItem(manualPos.has(d.id) ? "unpin position" : "pin position", null, () => togglePin(d)));
      ctxMenu.appendChild(ctxItem(`⚡ impact — what breaks if <b>${escHtml(d.label)}</b> dies`, null, () => enterBlast(d.id)));
      if (CARD_DISP.has(d.disp) || d.disp === "db") {
        /* H1: target only the kind(s) actually docked / dockable. Databases get
           the block too now — they can own volumes (owns-volume satellites). */
        const isCard = CARD_DISP.has(d.disp);
        const hasDb = isCard && (dbsOfApp.get(d.id) || []).some(db => !hidden.has(db.id));
        const r = isCard ? repoOfApp.get(d.id) : null;
        const hasRepo = !!r && !hidden.has(r.id);
        const ownVols = (volsOfOwner.get(d.id) || []).filter(v => !hidden.has(v.id));
        const appZones = isCard ? (zonesOfApp.get(d.id) || []).filter(z => !hidden.has(z.id)) : [];
        const dockedKinds = [], freeKinds = [];
        if (hasDb)  (effAbsorbDb(d.id)   ? dockedKinds : freeKinds).push("db");
        /* vol/zone: a satellite is "released" if its own force-release is set OR
           the owner's effective absorb is off — offer the inverse action. */
        if (ownVols.length)  (ownVols.some(v => !volReleased(v) && effAbsorbVol(d.id))   ? dockedKinds : freeKinds).push("vol");
        if (appZones.length) (appZones.some(z => !zoneReleased(z) && effAbsorbZone(d.id)) ? dockedKinds : freeKinds).push("zone");
        if (hasRepo) (effAbsorbRepo(d.id) ? dockedKinds : freeKinds).push("repo");
        if (dockedKinds.length) {
          ctxMenu.appendChild(ctxItem(`release satellites (${dockedKinds.join(" + ")})`, null,
            () => releaseSatellites(d.id, dockedKinds)));
        }
        if (freeKinds.length) {
          ctxMenu.appendChild(ctxItem(`absorb satellites → chips (${freeKinds.join(" + ")})`, null,
            () => absorbSatellites(d.id, freeKinds)));
        }
      }
      /* coalesce this node's KIND along a discovered axis (rollup), or expand it. */
      const coKind = coalesceKindOf(d);
      if (coKind && COALESCE_KINDS.includes(coKind) && availableAxes(coKind).length) {
        if (coalesceActive(coKind))
          ctxMenu.appendChild(ctxItem(`expand ${coKind} (coalesced by ${coalesceAxis.get(coKind)})`, null,
            () => setCoalesce(coKind, null)));
        ctxMenu.appendChild(ctxSubItem(`coalesce ${coKind} by ▸`, menu => buildCoalesceMenu(menu, coKind)));
      }
      const myEdges = ALL_EDGES.filter(e => (e.src === d.id || e.dst === d.id)
        && !hidden.has(e.src) && !hidden.has(e.dst));
      if (myEdges.length) {
        ctxMenu.appendChild(ctxSubItem("absorb edge ▸", menu => buildAbsorbEdgeMenu(menu, d)));
      }
      ctxMenu.appendChild(ctxSep());
      ctxMenu.appendChild(ctxItem(`isolate <b>${escHtml(d.label)}</b>`, null, () => isolate(d.id)));
      ctxMenu.appendChild(ctxItem(`hide <b>${escHtml(d.label)}</b>`, "danger", () => hideIds([d.id])));
      if (CARD_DISP.has(d.disp) && d.dgroup && d.dgroup !== "standalone") {
        ctxMenu.appendChild(ctxItem("hide siblings", "danger",
          () => hideIds(groupMembers.get(d.dgroup).map(m => m.id).filter(id => id !== d.id))));
        ctxMenu.appendChild(ctxItem(`hide group <b>${escHtml(d.dgroup)}</b>`, "danger",
          () => hideIds(groupMembers.get(d.dgroup).map(m => m.id))));
      }
    }
    if (hidden.size) {
      ctxMenu.appendChild(ctxItem(`show all hidden (${hidden.size})`, "restore", showAllHidden));
    }
    placeCtx(ev.clientX, ev.clientY);
  }

  function onClusterContext(ev, c) {
    ev.preventDefault();
    ev.stopPropagation();
    closeCtx();
    tooltip.classed("show", false);
    ctxMenu.appendChild(ctxItem(`collapse group <b>${escHtml(c.group)}</b>`, null, () => toggleGroup(c.group)));
    ctxMenu.appendChild(ctxItem(manualGroupPos.has(c.group) ? "unpin group" : "pin group position", null,
      () => toggleGroupPin(c.group, c)));
    ctxMenu.appendChild(ctxSep());
    ctxMenu.appendChild(ctxItem(`isolate group <b>${escHtml(c.group)}</b>`, null, () => isolateGroup(c.group)));
    ctxMenu.appendChild(ctxItem("hide other groups", "danger", () => hideOtherGroups(c.group)));
    ctxMenu.appendChild(ctxItem(`hide group <b>${escHtml(c.group)}</b>`, "danger",
      () => hideIds(groupMembers.get(c.group).map(m => m.id))));
    if (hidden.size) {
      ctxMenu.appendChild(ctxItem(`show all hidden (${hidden.size})`, "restore", showAllHidden));
    }
    placeCtx(ev.clientX, ev.clientY);
  }

  function hideIds(ids) {
    ids.forEach(id => hidden.add(id));
    updateHiddenUI();
    render({ fit: true });
  }
  function isolate(id) {
    const keep = new Set([id]);
    ALL_EDGES.forEach(e => {
      if (e.src === id) keep.add(e.dst);
      if (e.dst === id) keep.add(e.src);
    });
    ALL_NODES.forEach(n => { if (!keep.has(n.id)) hidden.add(n.id); });
    updateHiddenUI();
    render({ fit: true });
  }
  function isolateGroup(g) {
    const keep = new Set((groupMembers.get(g) || []).map(m => m.id));
    ALL_EDGES.forEach(e => {
      if (keep.has(e.src)) keep.add(e.dst);
      if (keep.has(e.dst)) keep.add(e.src);
    });
    ALL_NODES.forEach(n => { if (!keep.has(n.id)) hidden.add(n.id); });
    updateHiddenUI();
    render({ fit: true });
  }
  function hideOtherGroups(g) {
    APPS.forEach(a => { if (displayGroup(a) !== g) hidden.add(a.id); });
    // prune satellites that lost every visible consumer
    const visApps = new Set(APPS.filter(a => !hidden.has(a.id)).map(a => a.id));
    DBS.forEach(db => {
      const owners = ownersOfDb.get(db.id) || [];
      if (owners.length && !owners.some(o => visApps.has(o))) hidden.add(db.id);
    });
    VOLS.forEach(v => {
      const owners = ownersOfVol.get(v.id) || [];
      if (owners.length && !owners.some(o => visApps.has(o) || !hidden.has(o))) hidden.add(v.id);
    });
    REPOS.forEach(r => {
      const used = ALL_EDGES.some(e => e.kind === "deployed-from" && e.dst === r.id && !hidden.has(e.src));
      if (!used) hidden.add(r.id);
    });
    updateHiddenUI();
    render({ fit: true });
  }
  function unhide(id) { hidden.delete(id); updateHiddenUI(); render({ fit: true }); }
  function showAllHidden() { hidden.clear(); updateHiddenUI(); render({ fit: true }); }

  const hiddenSection = byId("hidden-section");
  const hiddenCountEl = byId("hidden-count");
  const hiddenListEl  = byId("hidden-list");

  function pruneStalePins() {
    /* M1: a hidden node's pin is stale — drop it so it can't resurface at a
       stale column position; a fully-hidden group loses its cluster pin too. */
    [...manualPos.keys()].forEach(id => { if (hidden.has(id)) manualPos.delete(id); });
    [...manualGroupPos.keys()].forEach(g => {
      const mem = groupMembers.get(g) || [];
      if (mem.length && mem.every(m => hidden.has(m.id))) manualGroupPos.delete(g);
    });
  }

  function updateHiddenUI() {
    pruneStalePins();
    /* the talos-homelab hub lives behind its own "homelab hub" toggle, not the
       generic hidden list — keep it out of this list and count. */
    const shown = [...hidden].filter(id => id !== HUB_ID);
    hiddenSection.hidden = shown.length === 0;
    hiddenCountEl.textContent = shown.length;
    hiddenListEl.innerHTML = "";
    shown.map(id => NODE_BY_ID.get(id)).filter(Boolean)
      .sort((a, b) => a.kind.localeCompare(b.kind) || repoShortName(a).localeCompare(repoShortName(b)))
      .forEach(n => {
        const row = document.createElement("div");
        row.className = "hidden-row";
        const dot = document.createElement("span");
        dot.className = "hidden-dot";
        dot.style.background = KIND_COLOR[n.kind] || "#888";
        dot.style.boxShadow = `0 0 6px ${KIND_COLOR[n.kind] || "#888"}`;
        const name = document.createElement("span");
        name.className = "hidden-name";
        name.textContent = repoShortName(n);
        name.title = n.id;
        const btn = document.createElement("button");
        btn.className = "hidden-restore";
        btn.textContent = "\u21a9";
        btn.title = "unhide " + repoShortName(n);
        btn.addEventListener("click", () => unhide(n.id));
        row.append(dot, name, btn);
        hiddenListEl.appendChild(row);
      });
  }
  bindControl("#btn-show-all", "click", showAllHidden);

  svg.on("contextmenu.systemGraph", ev => { ev.preventDefault(); closeCtx(); });
  listen(inputTarget, "click", closeCtx);
  listen(inputTarget, "keydown", ev => { if (ev.key === "Escape") closeCtx(); });

  /* --------------------------------- TOOLTIP ------------------------------- */
  const tooltip = d3.select(byId("tooltip"));
  function onHover(ev, d) {
    const color = KIND_COLOR[d.kind] || "#fff";
    const rows = [];
    rows.push(`<div class="tt-name"><span class="tt-kind" style="background:${color};box-shadow:0 0 8px ${color}"></span>${d.label || d.name}</div>`);
    rows.push(`<div class="tt-row"><span class="k">kind</span><span class="v">${d.kind}</span></div>`);
    if (APPLIKE(d.kind) && d.group) rows.push(`<div class="tt-row"><span class="k">group</span><span class="v">${d.group}</span></div>`);
    if (d.kind === "Repo") rows.push(`<div class="tt-row"><span class="k">source</span><span class="v">${repoOrigin(d)}</span></div>`);
    if (d.namespace)       rows.push(`<div class="tt-row"><span class="k">namespace</span><span class="v">${d.namespace}</span></div>`);
    if (d.attrs && d.attrs.node) rows.push(`<div class="tt-row"><span class="k">node</span><span class="v">${d.attrs.node}</span></div>`);
    if (d.kind === "Database") rows.push(`<div class="tt-row"><span class="k">engine</span><span class="v">${engineOf(d)}</span></div>`);
    if (d.attrs && d.attrs.replicas) rows.push(`<div class="tt-row"><span class="k">replicas</span><span class="v">${d.attrs.replicas}</span></div>`);
    if (d.kind === "Cloud") {
      const at = d.attrs || {};
      if (at.instanceType) rows.push(`<div class="tt-row"><span class="k">instance</span><span class="v">${at.instanceType}</span></div>`);
      if (at.region)   rows.push(`<div class="tt-row"><span class="k">region</span><span class="v">${at.region}</span></div>`);
      if (at.publicIp) rows.push(`<div class="tt-row"><span class="k">public ip</span><span class="v">${at.publicIp}</span></div>`);
      rows.push(`<div class="tt-row"><span class="k">reach</span><span class="v">${cloudPublic(d) ? "internet" : "private"}</span></div>`);
    }
    if (d.kind === "VM") rows.push(`<div class="tt-row"><span class="k">status</span><span class="v">${(d.attrs && d.attrs.status) || "unknown"}</span></div>`);
    if (d.kind === "Volume") {
      const at = d.attrs || {};
      if (at.storageClass) rows.push(`<div class="tt-row"><span class="k">storage class</span><span class="v">${at.storageClass}</span></div>`);
      if (at.capacity) rows.push(`<div class="tt-row"><span class="k">capacity</span><span class="v">${at.capacity}</span></div>`);
      if (at.phase)    rows.push(`<div class="tt-row"><span class="k">phase</span><span class="v">${at.phase}</span></div>`);
      if (at.backing)  rows.push(`<div class="tt-row"><span class="k">backing</span><span class="v">${at.backing}</span></div>`);
    }
    if (d.attrs && d.attrs.vip) rows.push(`<div class="tt-row"><span class="k">lb vip</span><span class="v">${d.attrs.vip}</span></div>`);
    if (d.kind === "Group") rows.push(`<div class="tt-row"><span class="k">members</span><span class="v">${d.count}</span></div>`);
    const deg = degree.get(d.id);
    if (deg) rows.push(`<div class="tt-row"><span class="k">edges</span><span class="v">${deg}</span></div>`);
    if (d.description) rows.push(`<div class="tt-desc">${d.description}</div>`);
    if (d.kind === "Group") rows.push(`<div class="tt-desc">Collapsed group — click to expand.</div>`);
    tooltip.html(rows.join("")).classed("show", true);
    moveTooltip(ev);
    highlight(d, true);
  }
  function moveTooltip(ev) {
    const pad = 18, tw = tooltip.node().offsetWidth, th = tooltip.node().offsetHeight;
    const origin = viewportOrigin();
    const cx = ev.clientX - origin.left, cy = ev.clientY - origin.top;
    let x = cx + pad, y = cy + pad;
    if (x + tw > W - 10) x = cx - tw - pad;
    if (y + th > H - 10) y = cy - th - pad;
    tooltip.style("left", x + "px").style("top", y + "px");
  }
  function onOut(ev, d) { tooltip.classed("show", false); highlight(d, false); }

  function highlight(d, on) {
    if (!on) {
      gNodes.selectAll(".node").classed("faded", false);
      gLinks.selectAll(".link").classed("faded", false);
      gClusters.selectAll(".cluster").classed("dimmed", false);
      return;
    }
    const nbr = neighborMap.get(d.id) || new Set();
    gNodes.selectAll(".node").classed("faded", n => n.id !== d.id && !nbr.has(n.id));
    gLinks.selectAll(".link").classed("faded", l => l.v !== d.id && l.w !== d.id);
    gClusters.selectAll(".cluster").classed("dimmed", true);
  }

  /* --------------------- THEMED MODAL + TOASTS (no natives) ---------------- */
  const modalOverlay = byId("modal-overlay");
  const modalTitle = byId("modal-title");
  const modalBody = byId("modal-body");
  const modalInput = byId("modal-input");
  const modalOk = byId("modal-ok");
  const modalCancel = byId("modal-cancel");
  let modalResolve = null;

  function openModal({ title, body, input = false, value = "", okText = "ok", danger = false }) {
    return new Promise(resolve => {
      modalResolve = resolve;
      modalTitle.textContent = title;
      modalBody.innerHTML = body || "";
      modalBody.hidden = !body;
      modalInput.hidden = !input;
      modalInput.value = value;
      modalOk.textContent = okText;
      modalOk.classList.toggle("danger", danger);
      modalOverlay.hidden = false;
      closeCtx();
      delay(() => { if (input) { modalInput.focus(); modalInput.select(); } else modalOk.focus(); }, 0);
    });
  }
  function settleModal(val) {
    if (!modalResolve) return;
    modalOverlay.hidden = true;
    const r = modalResolve;
    modalResolve = null;
    r(val);
  }
  listen(modalOk, "click", ev => { ev.stopPropagation(); settleModal(modalInput.hidden ? true : modalInput.value); });
  listen(modalCancel, "click", ev => { ev.stopPropagation(); settleModal(null); });
  listen(modalOverlay, "click", ev => { if (ev.target === modalOverlay) settleModal(null); ev.stopPropagation(); });
  listen(modalOverlay, "keydown", ev => {
    if (ev.key === "Enter") { ev.preventDefault(); settleModal(modalInput.hidden ? true : modalInput.value); }
    else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); settleModal(null); }
  });
  const themedPrompt = (title, value) => openModal({ title, input: true, value, okText: "save" });
  const themedConfirm = (title, body, okText = "delete") => openModal({ title, body, okText, danger: true });

  const toastsEl = byId("toasts");
  function toast(html) {
    if (signal.aborted) return;
    const t = document.createElement("div");
    t.className = "toast";
    t.innerHTML = html;
    toastsEl.appendChild(t);
    delay(() => t.classList.add("gone"), 2300);
    delay(() => t.remove(), 2800);
  }

  /* ----------------------------- SAVED VIEWS ------------------------------- */
  function loadViewStore() { return readStore("views", viewKey); }
  function saveViewStore(s) { writeStore("views", viewKey, s); }

  function snapshotState() {
    const t = d3.zoomTransform(svg.node());
    return {
      groupingMode,
      edgeOn: { ...edgeOn },
      collapsed: [...collapsed],
      hidden: [...hidden],
      manualPos: [...manualPos.entries()],
      manualGroupPos: [...manualGroupPos.entries()],
      absorbDb, absorbRepo, absorbVol,
      absorbXorDb: [...absorbXorDb],
      absorbXorRepo: [...absorbXorRepo],
      absorbXorVol: [...absorbXorVol],
      edgeDock: [...edgeDock.entries()].map(([h, m]) => [h, [...m.values()]]),
      incident: incidentMode,
      netdiff: netdiffOn,
      exposure: exposureOn,
      panelPos: panelPosSnapshot(),
      transform: { k: t.k, x: t.x, y: t.y }
    };
  }
  function applyState(s) {
    // Grouping mode first: the cluster aggregates must be rebuilt before the
    // collapse set / pinned centers below (both keyed by this mode's labels).
    groupingMode = s.groupingMode === "node" ? "node" : "group";
    rebuildGroups();
    syncGroupingToggle();
    Object.keys(edgeOn).forEach(k => setEdge(k, !s.edgeOn || s.edgeOn[k] !== false));
    collapsed.clear(); (s.collapsed || []).forEach(g => collapsed.add(g));
    hidden.clear();    (s.hidden || []).forEach(id => hidden.add(id));
    manualPos.clear(); (s.manualPos || []).forEach(([id, p]) => manualPos.set(id, p));
    manualGroupPos.clear(); (s.manualGroupPos || []).forEach(([g, p]) => manualGroupPos.set(g, p));
    absorbDb = !!s.absorbDb; absorbRepo = !!s.absorbRepo;
    /* volumes default ABSORBED — a view saved before volumes existed keeps them
       as chips rather than exploding into standalone nodes */
    absorbVol = s.absorbVol == null ? true : !!s.absorbVol;
    absorbXorDb.clear();   (s.absorbXorDb || []).forEach(id => absorbXorDb.add(id));
    absorbXorRepo.clear(); (s.absorbXorRepo || []).forEach(id => absorbXorRepo.add(id));
    absorbXorVol.clear();  (s.absorbXorVol || []).forEach(id => absorbXorVol.add(id));
    edgeDock.clear();
    (s.edgeDock || []).forEach(([h, list]) => {
      const m = new Map();
      list.forEach(x => m.set(dockKeyOf(x.nbrId, x.kind), x));
      edgeDock.set(h, m);
    });
    /* discovery modes (TALOS-gsgh.23/.25) — tolerated absent in older views.
       incidentMode is stored unconditionally; the classes only paint once
       /api/stats has actually answered (statsAvailable === true). */
    incidentMode = !!s.incident;
    syncIncidentToggle();
    netdiffOn = !!s.netdiff && DECLARED_PAIRS.size > 0 && OBSERVED_PAIRS.size > 0;
    syncNetdiffToggle();
    /* exposure overlay + panel spots (TALOS-gsgh.26/.28) — absent in old views */
    exposureOn = !!s.exposure && EXPOSURE_ANY;
    syncExposureToggle();
    if (s.panelPos && typeof s.panelPos === "object") applyPanelPositions(s.panelPos);
    syncAbsorbCheckbox();
    updateHiddenUI();
    render({ fit: !s.transform });
    if (s.transform) {
      svg.transition().duration(500)
        .call(zoom.transform, d3.zoomIdentity.translate(s.transform.x, s.transform.y).scale(s.transform.k));
    }
  }

  const viewSelect = byId("view-select");
  function refreshViewSelect(keep) {
    const names = Object.keys(loadViewStore()).sort();
    viewSelect.innerHTML = "";
    const ph = document.createElement("option");
    ph.value = "";
    ph.textContent = names.length ? "— saved views —" : "— no saved views —";
    viewSelect.appendChild(ph);
    names.forEach(n => {
      const o = document.createElement("option");
      o.value = n; o.textContent = n;
      viewSelect.appendChild(o);
    });
    if (keep && names.includes(keep)) viewSelect.value = keep;
  }
  bindControl("#btn-view-save", "click", async () => {
    const name = await themedPrompt("save view as", viewSelect.value || "");
    if (!name || !name.trim()) return;
    const store = loadViewStore();
    const existed = name.trim() in store;
    store[name.trim()] = snapshotState();
    saveViewStore(store);
    refreshViewSelect(name.trim());
    toast(`view <b>${escHtml(name.trim())}</b> ${existed ? "updated" : "saved"}`);
  });
  bindControl("#btn-view-load", "click", () => {
    const s = loadViewStore()[viewSelect.value];
    if (s) { applyState(s); toast(`view <b>${escHtml(viewSelect.value)}</b> loaded`); }
  });
  listen(viewSelect, "change", () => {
    const s = loadViewStore()[viewSelect.value];
    if (s) applyState(s);
  });
  bindControl("#btn-view-del", "click", async () => {
    const store = loadViewStore();
    const name = viewSelect.value;
    if (!name || !(name in store)) return;
    const ok = await themedConfirm("delete view", `delete saved view <b>${escHtml(name)}</b>? this cannot be undone.`);
    if (!ok) return;
    delete store[name];
    saveViewStore(store);
    refreshViewSelect();
    toast(`view <b>${escHtml(name)}</b> deleted`);
  });
  refreshViewSelect();

  /* ------------------------------ FUZZY SEARCH ------------------------------ */
  const searchInput = byId("search-input");
  const searchResults = byId("search-results");
  const SEARCH_POOL = ALL_NODES.map(n => ({
    id: n.id, kind: n.kind,
    name: n.kind === "Repo" ? repoShortName(n) : (n.name || n.id),
    fields: [n.name || "", n.id, n.group || "", ...hostsOf(n)].filter(Boolean)
  }));
  function searchMatches(q) {
    if (!q.trim()) return [];
    return SEARCH_POOL
      .map(p => ({ p, s: Math.max(...p.fields.map(f => fuzzyScore(q, f))) }))
      .filter(x => x.s > -Infinity)
      .sort((a, b) => b.s - a.s)
      .slice(0, 8)
      .map(x => x.p);
  }
  let searchSel = 0;
  function renderSearchResults(list) {
    searchResults.innerHTML = "";
    searchResults.hidden = !list.length;
    list.forEach((p, i) => {
      const row = document.createElement("div");
      row.className = "sr-row" + (i === searchSel ? " active" : "");
      row.setAttribute("role", "option");
      const dot = document.createElement("span");
      dot.className = "sr-dot";
      dot.style.background = KIND_COLOR[p.kind] || "#888";
      dot.style.boxShadow = `0 0 6px ${KIND_COLOR[p.kind] || "#888"}`;
      const nm = document.createElement("span");
      nm.className = "sr-name"; nm.textContent = p.name;
      const sub = document.createElement("span");
      const g = (NODE_BY_ID.get(p.id) || {}).group;
      sub.className = "sr-sub"; sub.textContent = p.kind + (g ? " · " + g : "");
      row.append(dot, nm, sub);
      row.addEventListener("mousedown", ev => { ev.preventDefault(); gotoNode(p.id); });
      searchResults.appendChild(row);
    });
  }
  listen(searchInput, "input", () => { searchSel = 0; renderSearchResults(searchMatches(searchInput.value)); });
  listen(searchInput, "keydown", ev => {
    const list = searchMatches(searchInput.value);
    if (ev.key === "ArrowDown") { ev.preventDefault(); searchSel = Math.min(searchSel + 1, list.length - 1); renderSearchResults(list); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); searchSel = Math.max(searchSel - 1, 0); renderSearchResults(list); }
    else if (ev.key === "Enter") { ev.preventDefault(); if (list[searchSel]) gotoNode(list[searchSel].id); }
    else if (ev.key === "Escape") { searchResults.hidden = true; searchInput.blur(); }
  });
  listen(searchInput, "blur", () => delay(() => { searchResults.hidden = true; }, 150));
  listen(searchInput, "focus", () => { if (searchInput.value) renderSearchResults(searchMatches(searchInput.value)); });

  function gotoNode(id) {
    searchResults.hidden = true;
    searchInput.blur();
    const orig = NODE_BY_ID.get(id);
    if (!orig) return;
    let changed = false;
    if (hidden.has(id)) { hidden.delete(id); changed = true; }
    if (APPLIKE(orig.kind)) {
      const g = displayGroup(orig);
      if (collapsed.has(g)) { collapsed.delete(g); changed = true; }
    }
    if (changed) { updateHiddenUI(); render({ fit: false }); }
    /* resolve a display target: the node itself, or — if it is folded away as a
       chip/mini-card — the card that carries it */
    let target = lastDisp.nodeById.get(id);
    if (!target && orig.kind === "Database") {
      const o = (ownersOfDb.get(id) || []).find(x => lastDisp.nodeById.get(x));
      if (o) target = lastDisp.nodeById.get(o);
    }
    if (!target && orig.kind === "Volume") {
      /* absorbed as a vol chip — focus the owning card instead */
      const o = (ownersOfVol.get(id) || []).find(x => lastDisp.nodeById.get(x));
      if (o) target = lastDisp.nodeById.get(o);
    }
    if (!target && orig.kind === "Repo") {
      const hosts = [...(appsOfRepo.get(id) || []), ...(dbsOfRepo.get(id) || [])];
      const h = hosts.find(x => lastDisp.nodeById.get(x));
      if (h) target = lastDisp.nodeById.get(h);
    }
    if (!target && APPLIKE(orig.kind)) {
      target = lastDisp.nodeById.get("group:" + displayGroup(orig));
    }
    if (!target) return;
    const k = Math.max(0.9, Math.min(1.6, d3.zoomTransform(svg.node()).k));
    const tx = W / 2 - target.x * k, ty = H / 2 - target.y * k;
    svg.transition().duration(650)
      .call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
    const tid = target.id;
    gNodes.selectAll("g.node").classed("search-hit", n => n.id === tid);
    delay(() => gNodes.selectAll("g.node").classed("search-hit", false), 2600);
  }

  /* ------------------------------- SUBTITLE -------------------------------- */
  (function setSubtitle() {
    const m = GRAPH.meta || {};
    const appN  = m.appCount  != null ? m.appCount  : (APPS.length - CLOUDS.length - VMS.length);
    const dbN   = m.dbCount   != null ? m.dbCount   : DBS.length;
    const repoN = m.repoCount != null ? m.repoCount : REPOS.length;
    const edgeN = m.edgeCount != null ? m.edgeCount : ALL_EDGES.length;
    const extra = [];
    if (CLOUDS.length) extra.push(`<b>${CLOUDS.length}</b> cloud`);
    if (VMS.length)    extra.push(`<b>${VMS.length}</b> vm${VMS.length > 1 ? "s" : ""}`);
    if (VOLS.length)   extra.push(`<b>${VOLS.length}</b> volume${VOLS.length > 1 ? "s" : ""}`);
    d3.select(byId("subtitle")).html(
      `<b>${repoN}</b> repos → <b>${appN}</b> apps → <b>${dbN}</b> databases`
      + (extra.length ? " · " + extra.join(" · ") : "")
      + ` · <b>${edgeN}</b> edges · dual GitOps`
    );
  })();

  /* legend rows for the new kinds only appear when the data carries them */
  (function legendKinds() {
    const show = (id, on) => { const el = byId(id); if (el) el.hidden = !on; };
    show("legend-cloud", CLOUDS.length > 0);
    show("legend-vm", VMS.length > 0);
    show("legend-vol", VOLS.length > 0);
    show("legend-zone", ZONES.length > 0);
  })();

  /* ------------------------------- RESIZE ---------------------------------- */
  function resize() {
    const w = mount ? mount.clientWidth : window.innerWidth;
    const h = mount ? mount.clientHeight : window.innerHeight;
    if (signal.aborted || !w || !h || (mount && W === w && H === h)) return;
    W = w; H = h;
    svg.attr("viewBox", [0, 0, W, H]);
    zoomToFit(300);
    panelPos.forEach((p, id) => placePanel(id, p.x, p.y));
  }
  const resizeObserver = mount && typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;


  /* ------------------------- SVG / PNG EXPORT -------------------------------
     "Download SVG" serializes the live graph into a fully standalone file:
     every element gets its computed style inlined (synthwave palette, glows,
     fonts survive without the page CSS), the vendored icons are embedded as
     data: URIs, the Google fonts are embedded as data: @font-face rules, and
     the CSS canvas background is reproduced with SVG gradients. "Download PNG"
     rasterizes that same SVG at high resolution (~2400px wide). The HTML
     chrome (header, panels, search, legend) lives outside the SVG, so exports
     are always clean screenshots regardless of the clean toggle. */
  const EXPORT_PROPS = [
    "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity",
    "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity",
    "font-family", "font-size", "font-weight", "font-style", "letter-spacing",
    "text-anchor", "text-transform", "paint-order", "display", "visibility"
  ];

  let fontCssPromise = null;
  function exportFontCss() {
    /* Embed the latin subsets of Chakra Petch + JetBrains Mono as data: URIs
       so both the standalone SVG and the <img> rasterization (which blocks all
       network fetches) render with the real faces. Cached per session. */
    if (fontCssPromise) return fontCssPromise;
    fontCssPromise = (async () => {
      const link = document.querySelector('link[href*="fonts.googleapis.com/css2"]');
      if (!link) return "";
      const css = await (await fetch(link.href, { signal })).text();
      const faces = css.match(/\/\* latin \*\/\s*@font-face\s*\{[^}]*\}/g)
        || css.match(/@font-face\s*\{[^}]*\}/g) || [];
      const out = [];
      for (const face of faces) {
        const url = (face.match(/url\((https:[^)]+)\)/) || [])[1];
        if (!url) continue;
        try {
          const bytes = new Uint8Array(await (await fetch(url, { signal })).arrayBuffer());
          let bin = "";
          for (let i = 0; i < bytes.length; i += 0x8000)
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          out.push(face.replace(url, "data:font/woff2;base64," + btoa(bin)));
        } catch { /* offline — viewer falls back to the stack's system fonts */ }
      }
      return out.join("\n");
    })();
    return fontCssPromise;
  }

  const iconDataUris = new Map();
  function iconToDataUri(href) {
    if (!iconDataUris.has(href)) {
      iconDataUris.set(href, (async () => {
        const blob = await (await fetch(href, { signal })).blob();
        return await new Promise((res, rej) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result);
          fr.onerror = rej;
          fr.readAsDataURL(blob);
        });
      })().catch(() => null));
    }
    return iconDataUris.get(href);
  }

  async function buildExportSvg() {
    const src = svg.node();
    const clone = src.cloneNode(true);

    /* inline computed styles — cloneNode preserves DOM order, so walk both */
    const srcEls = [src, ...src.querySelectorAll("*")];
    const dstEls = [clone, ...clone.querySelectorAll("*")];
    srcEls.forEach((el, i) => {
      const dst = dstEls[i];
      if (!dst || !dst.style) return;
      const cs = getComputedStyle(el);
      EXPORT_PROPS.forEach(prop => {
        const v = cs.getPropertyValue(prop);
        if (v) dst.style.setProperty(prop, v);
      });
    });

    /* frame the full layout (ignore the current pan/zoom) */
    const bb = computeBBox(lastDisp ? lastDisp.nodes : [], lastClusters || []);
    if (!isFinite(bb.minX)) throw new Error("empty graph — nothing to export");
    const pad = 60;
    const w = Math.ceil(bb.maxX - bb.minX + pad * 2);
    const h = Math.ceil(bb.maxY - bb.minY + pad * 2);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
    clone.setAttribute("viewBox", `0 0 ${w} ${h}`);
    clone.setAttribute("width", w);
    clone.setAttribute("height", h);
    const vp = clone.querySelector("g.viewport");
    if (vp) vp.setAttribute("transform", `translate(${pad - bb.minX},${pad - bb.minY})`);

    /* reproduce the CSS canvas background with SVG gradients */
    const NS = "http://www.w3.org/2000/svg";
    const defsEl = clone.querySelector("defs");
    const mk = (name, attrs, parent) => {
      const e = document.createElementNS(NS, name);
      Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
      parent.appendChild(e);
      return e;
    };
    const lg = mk("linearGradient", { id: "exp-bg", x1: 0, y1: 0, x2: 0, y2: 1 }, defsEl);
    mk("stop", { offset: "0%", "stop-color": "#0b0a1a" }, lg);
    mk("stop", { offset: "100%", "stop-color": "#08060f" }, lg);
    const r1 = mk("radialGradient", { id: "exp-glow1", cx: "50%", cy: "42%", r: "60%" }, defsEl);
    mk("stop", { offset: "0%", "stop-color": "rgb(124,92,255)", "stop-opacity": 0.10 }, r1);
    mk("stop", { offset: "100%", "stop-color": "rgb(124,92,255)", "stop-opacity": 0 }, r1);
    const r2 = mk("radialGradient", { id: "exp-glow2", cx: "82%", cy: "88%", r: "55%" }, defsEl);
    mk("stop", { offset: "0%", "stop-color": "rgb(255,43,214)", "stop-opacity": 0.07 }, r2);
    mk("stop", { offset: "100%", "stop-color": "rgb(255,43,214)", "stop-opacity": 0 }, r2);
    let ref = defsEl.nextSibling;
    ["url(#exp-bg)", "url(#exp-glow1)", "url(#exp-glow2)"].forEach(fill => {
      const r = document.createElementNS(NS, "rect");
      r.setAttribute("x", 0); r.setAttribute("y", 0);
      r.setAttribute("width", w); r.setAttribute("height", h);
      r.setAttribute("fill", fill);
      clone.insertBefore(r, ref);
    });

    /* embed every icon as a data: URI so the file is self-contained; each
       unique icon is stored ONCE as a <symbol> and referenced with <use>, so
       sixty argo chips cost one embedded copy instead of sixty */
    const XLINK = "http://www.w3.org/1999/xlink";
    const getHref = el => el.getAttribute("href") || el.getAttributeNS(XLINK, "href");
    const imgs = [...clone.querySelectorAll("image")];
    const hrefs = [...new Set(imgs.map(getHref).filter(hr => hr && !hr.startsWith("data:")))];
    const uriByHref = new Map();
    await Promise.all(hrefs.map(async hr => uriByHref.set(hr, await iconToDataUri(hr))));
    const symByHref = new Map();
    imgs.forEach(img => {
      const hr = getHref(img);
      if (!hr || hr.startsWith("data:")) return;
      const uri = uriByHref.get(hr);
      if (!uri) { img.remove(); return; }       // unreachable icon: drop, don't break
      let symId = symByHref.get(hr);
      if (!symId) {
        symId = "exp-ico-" + symByHref.size;
        const sym = document.createElementNS(NS, "symbol");
        sym.setAttribute("id", symId);
        sym.setAttribute("viewBox", "0 0 24 24");
        const si = document.createElementNS(NS, "image");
        si.setAttribute("width", 24);
        si.setAttribute("height", 24);
        si.setAttribute("preserveAspectRatio", "xMidYMid meet");
        si.setAttribute("href", uri);
        si.setAttributeNS(XLINK, "xlink:href", uri);
        sym.appendChild(si);
        defsEl.appendChild(sym);
        symByHref.set(hr, symId);
      }
      const use = document.createElementNS(NS, "use");
      ["x", "y", "width", "height", "class", "style", "transform"].forEach(a => {
        const v = img.getAttribute(a);
        if (v != null) use.setAttribute(a, v);
      });
      use.setAttribute("href", "#" + symId);
      use.setAttributeNS(XLINK, "xlink:href", "#" + symId);
      img.parentNode.replaceChild(use, img);
    });

    /* embed the theme fonts */
    const fontCss = await exportFontCss();
    if (fontCss) {
      const st = document.createElementNS(NS, "style");
      st.textContent = fontCss;
      clone.insertBefore(st, clone.firstChild);
    }

    const text = '<?xml version="1.0" encoding="UTF-8"?>\n'
      + new XMLSerializer().serializeToString(clone);
    return { text, width: w, height: h };
  }

  function downloadBlob(blob, name) {
    if (signal.aborted) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    const url = a.href;
    downloadUrls.add(url);
    delay(() => {
      URL.revokeObjectURL(url);
      downloadUrls.delete(url);
    }, 5000);
  }
  function exportStamp() {
    const d = new Date(), z = x => String(x).padStart(2, "0");
    return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
  }

  async function exportSvg() {
    try {
      const { text } = await buildExportSvg();
      if (signal.aborted) return;
      downloadBlob(new Blob([text], { type: "image/svg+xml;charset=utf-8" }),
        `system-graph-${exportStamp()}.svg`);
      toast("standalone <b>SVG</b> downloaded");
    } catch (e) {
      if (signal.aborted) return;
      console.error("svg export failed:", e);
      toast("svg export <b>failed</b> — see console");
    }
  }
  async function exportPng() {
    try {
      const { text, width, height } = await buildExportSvg();
      if (signal.aborted) return;
      /* Reddit-friendly sizing: at least ~2400px wide for small layouts,
         capped at 4096px wide for sprawling ones (keeps files postable). */
      const scale = Math.min(4096 / width, Math.max(2, 2400 / width));
      const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml;charset=utf-8" }));
      const img = new Image();
      try {
        await new Promise((res, rej) => {
          img.onload = res;
          img.onerror = () => rej(new Error("svg rasterization failed"));
          img.src = url;
        });
        if (signal.aborted) return;
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(res => canvas.toBlob(res, "image/png"));
        if (!blob) throw new Error("canvas.toBlob returned null");
        downloadBlob(blob, `system-graph-${exportStamp()}.png`);
        toast(`<b>PNG</b> downloaded · ${canvas.width}×${canvas.height}`);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      if (signal.aborted) return;
      console.error("png export failed:", e);
      toast("png export <b>failed</b> — see console");
    }
  }
  bindControl("#btn-export-svg", "click", exportSvg);
  bindControl("#btn-export-png", "click", exportPng);

  /* --------------------- NODE-DETAILS SIDEBAR (TALOS-gsgh.19) ---------------
     Click a node → right rail with the node's COMPLETE facts: its own attrs by
     kind plus its absorbed/related facts expanded (owned dbs w/ engine, the
     deploying repo, and every connected edge grouped by kind). Related rows are
     clickable: navigate/focus the node AND reselect it in the sidebar. The rail
     owns the right edge; the controls panel slides left while it is open (no
     overlap), and `.chrome` keeps it hidden in clean-screenshot mode. -------- */
  const detailsEl = byId("details");
  const detailsBody = byId("details-body");
  let selectedDetailsId = null;

  function updateDetailsSelection() {
    gNodes.selectAll("g.node").classed("selected", n => n.id === selectedDetailsId);
  }

  const escAttr = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const dtRow = (k, v, cls) =>
    `<div class="dt-row"><span class="k">${escHtml(k)}</span><span class="v${cls ? " " + cls : ""}">${v}</span></div>`;
  const dtPill = (cls, text) => `<span class="dt-pill ${cls}">${escHtml(text)}</span>`;

  function dtNodeRow(nbr, sub) {
    const color = KIND_COLOR[nbr.kind] || "#888";
    const nm = nbr.kind === "Repo" ? repoShortName(nbr)
      : nbr.kind === "Volume" ? volShortName(nbr) : (nbr.name || nbr.id);
    return `<button class="dt-node-row" data-goto="${escAttr(nbr.id)}" title="${escAttr(nbr.id)}">`
      + `<span class="dot" style="background:${color};box-shadow:0 0 6px ${color}"></span>`
      + `<span class="nm">${escHtml(nm)}</span>`
      + `<span class="sub">${escHtml(sub || nbr.kind)}</span>`
      + `<span class="go">⌖</span></button>`;
  }

  function buildDetailsHtml(n) {
    const color = KIND_COLOR[n.kind] || "#fff";
    const at = n.attrs || {};
    const out = [];

    out.push(`<div class="dt-name"><span class="dt-kind-dot" style="background:${color};box-shadow:0 0 10px ${color}"></span>${escHtml(n.kind === "Repo" ? repoShortName(n) : (n.name || n.id))}</div>`);
    out.push(`<div class="dt-id">${escHtml(n.id)}</div>`);
    if (n.description) out.push(`<p class="dt-desc">${escHtml(n.description)}</p>`);
    out.push(`<button class="dt-impact" data-impact="${escAttr(n.id)}" title="reverse-dependency blast radius: dims the rest of the graph and lists everything that transitively breaks">⚡ impact — what breaks if this dies</button>`);

    /* ---- own facts, by kind ---- */
    const facts = [dtRow("kind", escHtml(n.kind))];
    if (APPLIKE(n.kind)) {
      if (n.group) facts.push(dtRow("group", escHtml(n.group)
        + (displayGroup(n) !== n.group && String(displayGroup(n)).toLowerCase() !== String(n.group).toLowerCase()
          ? ` <span style="color:var(--muted)">(shown: ${escHtml(displayGroup(n))})</span>` : "")));
    }
    if (n.namespace) facts.push(dtRow("namespace", escHtml(n.namespace)));
    const g = gitopsOf(n);
    if (g) facts.push(dtRow("gitops", dtPill(g === "flux" ? "flux" : "argo", g)));
    if (n.kind === "Repo") {
      facts.push(dtRow("source", escHtml(repoOrigin(n))));
      if (/^https?:\/\//.test(n.name || n.id)) facts.push(dtRow("url", escHtml(n.name || n.id)));
      if (n.id === HUB_ID) facts.push(dtRow("role", "gitops hub (flux)"));
    }
    if (n.kind === "Database") {
      facts.push(dtRow("engine", dtPill("eng", engineOf(n))));
      if (at.replicas != null) facts.push(dtRow("replicas", `×${escHtml(at.replicas)}`));
    }
    if (n.kind === "Cloud") {
      if (at.instanceType) facts.push(dtRow("instance", escHtml(at.instanceType)));
      if (at.region) facts.push(dtRow("region", escHtml(at.region)));
      if (at.publicIp) facts.push(dtRow("public ip", escHtml(at.publicIp), "pub"));
      facts.push(dtRow("reach", cloudPublic(n) ? '<span class="pub">⇡ internet</span>' : "private"));
    }
    if (n.kind === "VM") {
      const st = String(at.status || "unknown");
      facts.push(dtRow("status", dtPill(/^running$/i.test(st) ? "run" : "stop", st.toLowerCase())));
      facts.push(dtRow("runtime", "kubevirt"));
    }
    if (n.kind === "Volume") {
      if (at.storageClass) facts.push(dtRow("storage class", escHtml(at.storageClass)));
      if (at.capacity) facts.push(dtRow("capacity", escHtml(at.capacity)));
      const ph = String(at.phase || "unknown");
      facts.push(dtRow("phase", dtPill(
        /^bound$/i.test(ph) ? "run" : /^pending$/i.test(ph) ? "warn" : "stop", ph.toLowerCase())));
      if (at.backing) facts.push(dtRow("backing",
        dtPill(/nfs/i.test(at.backing) ? "vol-nfs" : "vol-local", at.backing)));
    }
    if (at.vip) facts.push(dtRow("lb vip", escHtml(at.vip)));
    const deg = degree.get(n.id);
    if (deg) facts.push(dtRow("edges", String(deg)));
    out.push(`<div class="dt-section"><div class="dt-label">facts</div>${facts.join("")}</div>`);

    /* ---- live status (TALOS-gsgh.23) — only when /api/stats knows this node */
    const st = statOf(n.id);
    if (st) {
      const live = [];
      const hs = healthScoreOf(st);
      if (hs != null) live.push(dtRow("health",
        `<span class="hs-txt ${healthClass(hs)}">◉ ${hs}/100</span>`));
      if (st.ready != null) live.push(dtRow("pods", dtPill(
        st.ready === "ready" ? "run" : st.ready === "degraded" ? "warn" : "stop", st.ready)));
      if (st.restarts != null) live.push(dtRow("restarts",
        st.restarts > 0 ? `<span class="warn-txt">⟳ ${escHtml(st.restarts)}</span>` : "0"));
      /* richer alert info (TALOS-gsgh.27): render the actual firing alerts when
         the backend sends alertList; fall back to the bare count otherwise */
      const alertList = Array.isArray(st.alertList)
        ? st.alertList.filter(a => a && (a.name || a.severity || a.summary)) : null;
      if (alertList && alertList.length) {
        live.push(dtRow("alerts", `<span class="down-txt">⚠ ${alertList.length} firing</span>`));
        live.push(`<div class="dt-alerts">` + alertList.map(a => {
          const sev = String(a.severity || "info").toLowerCase();
          const cls = sev === "critical" ? "crit" : sev === "warning" ? "warn" : "info";
          return `<div class="dt-alert"><span class="dt-sev ${cls}">${escHtml(sev)}</span>`
            + `<span class="anm" title="${escAttr(a.name || "alert")}">${escHtml(a.name || "alert")}</span>`
            + (a.summary ? `<div class="asum">${escHtml(a.summary)}</div>` : "")
            + `</div>`;
        }).join("") + `</div>`);
      } else if (st.alerts != null) {
        live.push(dtRow("alerts",
          st.alerts > 0 ? `<span class="down-txt">⚠ ${escHtml(st.alerts)} firing</span>` : "none"));
      }
      if (st.conns != null) live.push(dtRow("connections", "⇅ " + escHtml(st.conns)));
      if (st.cpu != null) live.push(dtRow("cpu", escHtml(st.cpu)));
      if (st.mem != null) live.push(dtRow("mem", escHtml(st.mem)));
      if (live.length) {
        out.push(`<div class="dt-section"><div class="dt-label">live status</div>${live.join("")}`
          + (statsData && statsData.generatedAt
            ? `<div class="dt-empty">as of ${escHtml(statsData.generatedAt)}</div>` : "")
          + `</div>`);
      }
    }

    /* ---- event / log tails (TALOS-gsgh.26) — lazy, collapsible, 404-proof */
    out.push(logsSectionHtml(n));

    /* ---- ingress hosts — ALL of them, talos00 + public tinted apart ---- */
    const hosts = hostsOf(n);
    if (hosts.length) {
      out.push(`<div class="dt-section"><div class="dt-label">ingress hosts (${hosts.length})</div>`
        + hosts.map(h => dtRow(/\.talos00$/.test(h) ? "internal" : "public",
            "⤷ " + escHtml(h), /\.talos00$/.test(h) ? "host" : "pub")).join("")
        + `</div>`);
    }

    /* ---- absorbed / related satellites, expanded ---- */
    const owned = (dbsOfApp.get(n.id) || []).filter(db => !hidden.has(db.id));
    if (owned.length) {
      out.push(`<div class="dt-section"><div class="dt-label">owns databases (${owned.length})</div>`
        + owned.map(db => dtNodeRow(db,
            engineOf(db) + (db.attrs && db.attrs.replicas ? ` ×${db.attrs.replicas}` : ""))).join("")
        + `</div>`);
    }
    /* ---- owned volumes (TALOS-gsgh.29) — full storage facts per PVC, shown
       whether the volume is currently a chip or a standalone node ---- */
    const ownedVols = (volsOfOwner.get(n.id) || []).filter(v => !hidden.has(v.id));
    if (ownedVols.length) {
      out.push(`<div class="dt-section"><div class="dt-label">volumes (${ownedVols.length})</div>`
        + ownedVols.map(v => {
            const va = v.attrs || {};
            const sub = [va.capacity, va.phase].filter(Boolean).join(" · ") || "volume";
            const facts2 = [va.storageClass,
              va.backing && va.backing !== va.storageClass ? va.backing : null]
              .filter(Boolean).join(" · ");
            return dtNodeRow(v, sub)
              + (facts2 ? `<div class="dt-vol-facts">⛁ ${escHtml(facts2)}</div>` : "");
          }).join("")
        + `</div>`);
    }
    const depRepo = APPLIKE(n.kind) ? repoOfApp.get(n.id)
      : n.kind === "Database" ? repoOfDb.get(n.id) : null;
    if (depRepo) {
      out.push(`<div class="dt-section"><div class="dt-label">deployed from</div>`
        + dtNodeRow(depRepo, repoOrigin(depRepo)) + `</div>`);
    }
    if (n.kind === "Database") {
      const owners = (ownersOfDb.get(n.id) || []).map(o => NODE_BY_ID.get(o)).filter(Boolean);
      if (owners.length) {
        out.push(`<div class="dt-section"><div class="dt-label">owned by (${owners.length})</div>`
          + owners.map(o => dtNodeRow(o, o.namespace || o.group || o.kind)).join("") + `</div>`);
      }
    }
    if (n.kind === "Volume") {
      const owners = (ownersOfVol.get(n.id) || []).map(o => NODE_BY_ID.get(o)).filter(Boolean);
      if (owners.length) {
        out.push(`<div class="dt-section"><div class="dt-label">mounted by (${owners.length})</div>`
          + owners.map(o => dtNodeRow(o, o.namespace || o.group || o.kind)).join("") + `</div>`);
      }
    }
    if (n.kind === "Repo") {
      const deployed = [...(appsOfRepo.get(n.id) || []), ...(dbsOfRepo.get(n.id) || [])]
        .map(id => NODE_BY_ID.get(id)).filter(Boolean);
      if (deployed.length) {
        out.push(`<div class="dt-section"><div class="dt-label">deploys (${deployed.length})</div>`
          + deployed.map(x => dtNodeRow(x, x.kind === "Database" ? "db · " + engineOf(x)
              : (x.namespace || x.group || x.kind))).join("") + `</div>`);
      }
    }

    /* ---- live peers (TALOS-gsgh.22): talks-to neighbors ranked by flows ---- */
    const talks = ALL_EDGES.filter(e => e.kind === "talks-to" && (e.src === n.id || e.dst === n.id));
    if (talks.length) {
      const peerRows = list => list.slice()
        .sort((a, b) => flowsOf(b) - flowsOf(a))
        .map(e => {
          const nbr = NODE_BY_ID.get(e.src === n.id ? e.dst : e.src);
          if (!nbr) return "";
          const f = flowsOf(e), dr = droppedOf(e), ports = portsOf(e);
          const sub = (f ? fmtFlows(f) + " flows" : "observed")
            + (dr ? ` · ✕${fmtFlows(dr)}` : "")
            + (ports.length ? ` · :${ports.slice(0, 3).join(",:")}` : "");
          return dtNodeRow(nbr, sub);
        }).join("");
      const outb = talks.filter(e => e.src === n.id);
      const inb  = talks.filter(e => e.dst === n.id);
      const sw = EDGE_COLOR["talks-to"];
      const head = (label, count) =>
        `<div class="dt-edge-head"><span class="sw" style="background:${sw};box-shadow:0 0 6px ${sw}"></span>`
        + `<span class="nm">${label} (${count})</span></div>`;
      out.push(`<div class="dt-section"><div class="dt-label">live peers (${talks.length})</div>`
        + (outb.length ? head("outbound →", outb.length) + peerRows(outb) : "")
        + (inb.length  ? head("← inbound", inb.length)  + peerRows(inb)  : "")
        + `</div>`);
    }

    /* ---- every connected edge, grouped by kind ---- */
    const byKind = new Map();
    ALL_EDGES.forEach(e => {
      if (e.src !== n.id && e.dst !== n.id) return;
      const nbr = NODE_BY_ID.get(e.src === n.id ? e.dst : e.src);
      if (!nbr) return;
      if (!byKind.has(e.kind)) byKind.set(e.kind, []);
      byKind.get(e.kind).push({ nbr, dir: e.src === n.id ? "→" : "←" });
    });
    if (byKind.size) {
      const kinds = ["serves", "owns-db", "deployed-from", "depends-on", "talks-to", "netpol",
                     ...byKind.keys()].filter((k, i, a) => byKind.has(k) && a.indexOf(k) === i);
      out.push(`<div class="dt-section"><div class="dt-label">connections</div>`
        + kinds.map(k => {
            const sw = EDGE_COLOR[k] || "#888";
            const rows = byKind.get(k);
            return `<div class="dt-edge-head"><span class="sw" style="background:${sw};box-shadow:0 0 6px ${sw}"></span>`
              + `<span class="nm">${escHtml(k)} (${rows.length})</span></div>`
              + rows.map(r => dtNodeRow(r.nbr, r.dir + " " + r.nbr.kind.toLowerCase())).join("");
          }).join("")
        + `</div>`);
    } else {
      out.push(`<div class="dt-section"><div class="dt-label">connections</div><div class="dt-empty">no edges</div></div>`);
    }
    return out.join("");
  }

  let detailsMode = null;        // "node" | "impact" — what the rail is showing
  function openDetails(id) {
    const n = NODE_BY_ID.get(id);
    if (!n) return;
    selectedDetailsId = id;
    detailsMode = "node";
    requestLogs(id);              // lazy event/log tail — sets a loading stub first
    detailsBody.innerHTML = buildDetailsHtml(n);
    detailsEl.hidden = false;
    modeRoot.classList.add("details-open");
    detailsEl.scrollTop = 0;
    updateDetailsSelection();
    scheduleHashUpdate();
  }
  function closeDetails() {
    if (detailsEl.hidden) return;
    detailsEl.hidden = true;
    selectedDetailsId = null;
    detailsMode = null;
    modeRoot.classList.remove("details-open");
    clearBlast();                 // closing the rail also clears a blast radius
    updateDetailsSelection();
    scheduleHashUpdate();
  }
  /* refresh the open node view in place (stats poll) without losing scroll */
  function refreshOpenDetails() {
    if (detailsEl.hidden || detailsMode !== "node" || !selectedDetailsId) return;
    const n = NODE_BY_ID.get(selectedDetailsId);
    if (!n) return;
    const top = detailsEl.scrollTop;
    detailsBody.innerHTML = buildDetailsHtml(n);
    detailsEl.scrollTop = top;
  }
  /* related-node rows: navigate/focus the node and reselect it in the sidebar;
     impact button enters blast-radius mode; clear restores the node view */
  listen(detailsBody, "click", ev => {
    const imp = ev.target.closest("[data-impact]");
    if (imp) {
      ev.stopPropagation();
      enterBlast(imp.getAttribute("data-impact"));
      return;
    }
    if (ev.target.closest(shell.selector("#dt-blast-clear"))) {
      ev.stopPropagation();
      const root = selectedDetailsId;
      clearBlast();
      if (root) openDetails(root); else closeDetails();
      return;
    }
    const row = ev.target.closest("[data-goto]");
    if (!row) return;
    ev.stopPropagation();
    const id = row.getAttribute("data-goto");
    openDetails(id);
    gotoNode(id);
  });
  listen(byId("details-close"), "click", ev => {
    ev.stopPropagation();
    closeDetails();
  });
  listen(detailsEl, "click", ev => ev.stopPropagation());  // keep click-away out
  /* close on Escape — capture phase so an open ctx menu wins the first press
     (the bubble-phase listener closes it); the next Escape closes the rail.
     The modal swallows its own Escape. */
  listen(inputTarget, "keydown", ev => {
    if (ev.key !== "Escape") return;
    if (!modalOverlay.hidden || !ctxMenu.hidden || !ctxSub.hidden) return;
    if (!searchResults.hidden && document.activeElement === searchInput) return;
    if (tourActive()) { exitTour(); return; }   // tour owns Escape while running
    closeDetails();
  }, true);
  /* click-away: empty canvas / background closes it; clicks inside the details
     rail, controls, search, menus or modal keep it open (node clicks reopen). */
  listen(inputTarget, "click", ev => {
    if (detailsEl.hidden) return;
    if (ev.target.closest(shell.selector("#details, #controls, #search, #legend, #talkers, #tour, .ctx-menu, .modal-overlay, #view-tabs"))) return;
    closeDetails();
  });

  /* ----------------------------- DOCS TAB (TALOS-gsgh.14) -------------------
     Header view switcher: graph ⇄ docs. The docs view fetches /api/schema and
     renders the annotation contract (key → what it drives, description, live
     coverage bar + missing examples) and the source CRDs/GVRs the graph is
     derived from. Defensive against a missing endpoint (static snapshot /
     backend down) with a themed empty state + retry. ------------------------ */
  const docsView = byId("docs-view");
  const docsContent = byId("docs-content");
  const docsMeta = byId("docs-meta");
  const tabGraph = byId("tab-graph");
  const tabDocs = byId("tab-docs");
  let docsRequested = false;
  let lastSchema = null;   // retained for the AI-prompt export

  function setActiveView(view) {
    const docs = view === "docs";
    modeRoot.classList.toggle("docs", docs);
    docsView.hidden = !docs;
    tabGraph.classList.toggle("active", !docs);
    tabDocs.classList.toggle("active", docs);
    tabGraph.setAttribute("aria-selected", String(!docs));
    tabDocs.setAttribute("aria-selected", String(docs));
    closeCtx();
    tooltip.classed("show", false);
    if (docs && !docsRequested) { docsRequested = true; loadSchema(); }
  }
  listen(tabGraph, "click", ev => { ev.stopPropagation(); setActiveView("graph"); });
  listen(tabDocs, "click", ev => { ev.stopPropagation(); setActiveView("docs"); });

  async function loadSchema() {
    if (!apiDirectory) {
      docsContent.textContent = "Schema data is unavailable for this graph.";
      return;
    }
    docsContent.innerHTML = `<div class="docs-empty">loading schema…</div>`;
    try {
      const r = await requestData("schema");
      if (!r.ok) throw new Error("HTTP " + r.status);
      const schema = await r.json();
      if (signal.aborted) return;
      if (!schema || (!Array.isArray(schema.annotations) && !Array.isArray(schema.sources)))
        throw new Error("malformed /api/schema payload");
      lastSchema = schema;
      renderSchema(schema);
    } catch (e) {
      if (!signal.aborted) renderSchemaUnavailable(e);
    }
  }

  function renderSchemaUnavailable(err) {
    docsMeta.textContent = "how the system graph derives itself from cluster metadata";
    docsContent.innerHTML =
      `<div class="docs-empty">schema endpoint <b>not available</b><br/>`
      + `GET /api/schema — ${escHtml((err && err.message) || "offline")}<br/>`
      + `serve the demo through the system-graph server to load the live annotation contract.`
      + `<br/><button class="btn" id="${shell.id("docs-retry")}">↻ retry</button></div>`;
    const b = byId("docs-retry");
    if (b) b.addEventListener("click", ev => { ev.stopPropagation(); loadSchema(); });
  }

  function covHtml(c) {
    if (!c || (c.total == null && c.declared == null)) return "";
    const declared = Number(c.declared) || 0;
    const total = Number(c.total) || 0;
    const pct = c.pct != null ? Number(c.pct) : (total ? Math.round((declared / total) * 100) : 0);
    let html = `<div class="anno-cov">`
      + `<div class="cov-bar"><div class="cov-fill${pct < 50 ? " low" : ""}" style="width:${Math.min(100, pct)}%"></div></div>`
      + `<span class="cov-num"><b>${declared}</b>/${total} declared · ${pct}%</span></div>`;
    const miss = Array.isArray(c.missingExamples) ? c.missingExamples.slice(0, 6) : [];
    if (miss.length) {
      const more = Math.max(0, total - declared - miss.length);
      html += `<div class="anno-missing">missing: `
        + miss.map(m => `<span class="mx">${escHtml(m)}</span>`).join("")
        + (more > 0 ? ` +${more} more` : "") + `</div>`;
    }
    // sub-metrics (TALOS-gsgh): talos00 vs child-repo source split + worst namespaces
    html += covBreakdown("by source · talos00 vs child repos", c.bySource);
    html += covBreakdown("by namespace · worst-covered", c.byNamespace);
    return html;
  }

  /* collapsible declared-of-total mini-bar list for a coverage breakdown slice. */
  function covBreakdown(title, arr) {
    if (!Array.isArray(arr) || !arr.length) return "";
    const rows = arr.slice(0, 12).map(b => {
      const t = Number(b.total) || 0, d = Number(b.declared) || 0, p = t ? Math.round(d / t * 100) : 0;
      return `<div class="cov-row"><span class="cov-lbl" title="${escHtml(b.label)}">${escHtml(b.label)}</span>`
        + `<span class="cov-mini"><span class="cov-mini-fill${p < 50 ? " low" : ""}" style="width:${Math.min(100, p)}%"></span></span>`
        + `<span class="cov-rn">${d}/${t}</span></div>`;
    }).join("");
    return `<details class="cov-break"><summary>${escHtml(title)} (${arr.length})</summary>`
      + `<div class="cov-rows">${rows}</div></details>`;
  }

  /* ── AI-prompt export (TALOS-gsgh): copy/download a directive + the live coverage
     stats so you can paste it into Claude and get a per-repo "add these annotations"
     checklist back. The SAME directive is filed as the improve-annotation-coverage
     skill. ── */
  const COVERAGE_DIRECTIVE =
  `Improve the annotation coverage of the catalyst-homelab **system-graph**.

  The graph derives its nodes (App / Database / Volume / Zone / Repo / Cloud / VM) and
  edges (serves / owns-db / owns-volume / deployed-from / depends-on / ingress / netpol /
  talks-to) from a FIXED contract of annotations & labels on Kubernetes objects. The
  report below is the LIVE coverage of each key: how many objects declare it out of the
  total, broken down by GitOps SOURCE ("talos-homelab" = the Flux monorepo you edit
  directly; any other label = an ArgoCD CHILD REPO) and by NAMESPACE (worst-covered first).

  GOAL: raise coverage of the high-signal keys. For each under-covered annotation produce
  a concrete, per-repo checklist of what to add:

  1. Prioritise talos-homelab (talos00) FIRST — those manifests live in this repo and you
     can edit them now. Give the file path (infrastructure/base/... or applications/...),
     the key, and the value to set.
  2. Then the CHILD REPOS (ArgoCD): group gaps by repo name; note the change lands in that
     app's own repo, not talos-homelab.
  3. SKIP keys that are intentionally sparse (catalyst.graph/depends-on is opt-in;
     app.kubernetes.io/name|app only apply to LoadBalancer apps) — call them out instead
     of forcing coverage.

  What each key drives: gethomepage.dev/name|group|icon|description set the App node's
  label / grouping / icon / tooltip; catalyst.graph/depends-on draws app->app edges;
  app.kubernetes.io/part-of attributes a datastore to its owning app. Infer sensible
  values from the app name/namespace where obvious; flag where a human must decide.

  OUTPUT: a markdown checklist grouped by repo, each row "file -> key -> value (why)",
  then a one-line summary of the coverage lift it buys.`;

  function buildCoveragePrompt(schema) {
    const stats = schema ? JSON.stringify(schema, null, 2) : "(no /api/schema loaded)";
    return COVERAGE_DIRECTIVE
      + "\n\n--- LIVE COVERAGE REPORT (GET /api/schema) ---\n\n```json\n" + stats + "\n```\n";
  }
  function flashBtn(id, msg) {
    const b = byId(id);
    if (signal.aborted || !b) return;
    const o = b.textContent; b.textContent = msg;
    delay(() => { b.textContent = o; }, 1500);
  }
  function exportPromptCopy() {
    const txt = buildCoveragePrompt(lastSchema);
    (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject())
      .then(() => flashBtn("btn-export-prompt", "✓ copied"))
      .catch(() => { // fallback for non-secure contexts
        if (signal.aborted) return;
        const ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta);
        ta.select(); try { document.execCommand("copy"); flashBtn("btn-export-prompt", "✓ copied"); } catch {}
        document.body.removeChild(ta);
      });
  }
  function exportPromptDownload() {
    const blob = new Blob([buildCoveragePrompt(lastSchema)], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = "annotation-coverage-prompt.md";
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
    flashBtn("btn-download-prompt", "✓ saved");
  }
  listen(byId("btn-export-prompt"), "click", exportPromptCopy);
  listen(byId("btn-download-prompt"), "click", exportPromptDownload);

  function renderSchema(schema) {
    const annos = Array.isArray(schema.annotations) ? schema.annotations : [];
    const sources = Array.isArray(schema.sources) ? schema.sources : [];
    const bits = [`${annos.length} annotation${annos.length === 1 ? "" : "s"}`,
                  `${sources.length} source${sources.length === 1 ? "" : "s"}`];
    if (schema.generatedAt) bits.push("generated " + schema.generatedAt);
    docsMeta.textContent = bits.join(" · ");

    const out = [];
    out.push(`<div class="docs-section-label">annotations</div>`);
    out.push(`<p class="docs-section-note">the annotation contract — keys the graph reads off cluster objects, what each one drives, and live declaration coverage.</p>`);
    if (!annos.length) {
      out.push(`<div class="docs-empty">no annotations in the schema payload</div>`);
    } else {
      annos.forEach(a => {
        const drives = [].concat(a.drives || []).filter(Boolean).map(escHtml).join(" · ");
        out.push(`<div class="anno-card">`
          + `<div class="anno-top"><span class="anno-key">${escHtml(a.key || "(unnamed)")}</span>`
          + (drives ? `<span class="anno-drives">drives: ${drives}</span>` : "")
          + `</div>`
          + (a.description ? `<div class="anno-desc">${escHtml(a.description)}</div>` : "")
          + covHtml(a.coverage)
          + `</div>`);
      });
    }

    out.push(`<div class="docs-section-label">sources</div>`);
    out.push(`<p class="docs-section-note">the CRDs / GVRs the graph is derived from, what each produces, and the live object count.</p>`);
    if (!sources.length) {
      out.push(`<div class="docs-empty">no sources in the schema payload</div>`);
    } else {
      out.push(`<div class="src-wrap"><table class="src-table">`
        + `<thead><tr><th>kind</th><th>gvr</th><th>produces</th><th style="text-align:right">live count</th></tr></thead><tbody>`
        + sources.map(s =>
            `<tr><td class="skind">${escHtml(s.kind || "")}</td>`
            + `<td class="gvr">${escHtml(s.gvr || "")}</td>`
            + `<td>${escHtml([].concat(s.produces || []).filter(Boolean).join(" · "))}</td>`
            + `<td class="cnt">${s.count != null ? escHtml(s.count) : "—"}</td></tr>`).join("")
        + `</tbody></table></div>`);
    }
    docsContent.innerHTML = out.join("");
  }

  /* ------------------- TOP TALKERS PANEL (TALOS-gsgh.22) --------------------
     Ranked src → dst talks-to pairs by observed hubble flow count. Only shown
     when the data actually carries attrs.flows; click focuses the source node
     and opens its details (live peers section carries the rest). ------------ */
  (function buildTalkersPanel() {
    const panel = byId("talkers");
    const list = byId("talkers-list");
    if (!panel || !list) return;
    if (!FLOW_EDGES.length) { panel.hidden = true; return; }
    const top = FLOW_EDGES.slice().sort((a, b) => flowsOf(b) - flowsOf(a)).slice(0, 10);
    list.innerHTML = "";
    top.forEach(e => {
      const s = NODE_BY_ID.get(e.src), t = NODE_BY_ID.get(e.dst);
      if (!s || !t) return;
      const dr = droppedOf(e), ports = portsOf(e);
      const row = document.createElement("button");
      row.className = "tk-row" + (dr > 0 ? " dropped" : "");
      row.title = `${e.src} → ${e.dst} · ${flowsOf(e)} flows`
        + (dr ? ` · ${dr} dropped` : "") + (ports.length ? ` · ports ${ports.join(", ")}` : "");
      row.innerHTML =
        `<span class="tk-pair">${escHtml(s.name || s.id)} <span class="arr">→</span> ${escHtml(t.name || t.id)}</span>`
        + `<span class="tk-flows">${fmtFlows(flowsOf(e))}${dr > 0 ? ` <span class="drop">✕${fmtFlows(dr)}</span>` : ""}</span>`;
      row.addEventListener("click", ev => {
        ev.stopPropagation();
        setEdge("talks-to", true);     // make the flow visible before focusing it
        gotoNode(e.src);
        openDetails(e.src);
      });
      list.appendChild(row);
    });
    panel.hidden = false;
  })();

  /* ------------- LIVE-STATUS BADGES + INCIDENT MODE (TALOS-gsgh.23) ---------
     GET /api/stats polled every ~20s (paused while the tab is hidden). Badges
     paint onto the existing node groups — no relayout: a pod-ready ring on the
     top-left corner (green/amber/red/grey), ⚠ alerts + ⟳ restarts pills along
     the top edge, and a CNPG connection count under Database cards. Collapsed
     super-cards aggregate their members (worst ready wins, counts sum).
     A 404 hides the whole feature — no badges, no toggle, no errors. -------- */
  const STATS_INTERVAL = 20000;
  let statsAvailable = null;     // null = unknown yet · true = live · false = absent (404)
  let statsData = null;          // { generatedAt, nodes: { id: {ready,restarts,alerts,conns,cpu,mem} } }
  let statsTimer = null;
  let incidentMode = false;

  function statOf(id) {
    return (statsData && statsData.nodes && statsData.nodes[id]) || null;
  }
  const READY_RANK = { down: 3, degraded: 2, ready: 1 };
  function worstReady(a, b) {
    return (READY_RANK[b] || 0) > (READY_RANK[a] || 0) ? b : a;
  }
  function nodeStatsAgg(d) {
    if (!statsData) return null;
    if (d.disp === "super") {
      let ready = null, restarts = 0, alerts = 0, any = false;
      (d.members || []).forEach(id => {
        const s = statOf(id);
        if (!s) return;
        any = true;
        restarts += s.restarts || 0;
        alerts += s.alerts || 0;
        ready = worstReady(ready, s.ready);
      });
      return any ? { ready, restarts, alerts } : null;
    }
    return statOf(d.id);
  }

  function paintStatusBadges() {
    gNodes.selectAll("g.node").each(function (d) {
      const g = d3.select(this);
      g.selectAll("g.status").remove();
      if (statsAvailable !== true || d.disp === "repo" || d.disp === "vol") return;   // repos/volumes aren't workloads
      const s = nodeStatsAgg(d);
      const grp = g.append("g").attr("class", "status");
      const ready = s ? s.ready : null;
      const cls = ready === "ready" ? "ok" : ready === "degraded" ? "warn"
        : ready === "down" ? "down" : "none";
      grp.append("circle").attr("class", "st-ring st-" + cls)
        .attr("cx", -d.w / 2).attr("cy", -d.h / 2).attr("r", 5);
      let bx = d.w / 2 - 4;
      const badge = (bcls, txt) => {
        const w = 10 + txt.length * 5.4;
        bx -= w;
        const b = grp.append("g").attr("class", "st-badge " + bcls)
          .attr("transform", `translate(${bx},${-d.h / 2})`);
        b.append("rect").attr("x", 0).attr("y", -7).attr("width", w).attr("height", 14).attr("rx", 7);
        b.append("text").attr("x", w / 2).attr("y", 3).attr("text-anchor", "middle").text(txt);
        bx -= 5;
      };
      if (s && s.alerts > 0) badge("st-alerts", "⚠ " + s.alerts);
      if (s && s.restarts > 0) badge("st-restarts", "⟳ " + s.restarts);
      if (d.disp === "db" && s && s.conns != null) {
        grp.append("text").attr("class", "st-conns")
          .attr("x", d.w / 2 - 4).attr("y", d.h / 2 + 11).attr("text-anchor", "end")
          .text("⇅ " + s.conns + " conns");
      }
      /* composite health score (TALOS-gsgh.26) — ring + number on the bottom-
         left corner; super-cards average their members' scores */
      const sc = healthScoreAgg(d);
      if (sc != null) {
        const hcls = healthClass(sc);
        const hg = grp.append("g").attr("class", "hs hs-" + hcls)
          .attr("transform", `translate(${-d.w / 2},${d.h / 2})`);
        const r = 8, circ = 2 * Math.PI * r;
        hg.append("circle").attr("class", "hs-bg").attr("r", r);
        hg.append("circle").attr("class", "hs-arc").attr("r", r)
          .attr("stroke-dasharray", `${(circ * sc / 100).toFixed(1)} ${circ.toFixed(1)}`)
          .attr("transform", "rotate(-90)");
        hg.append("text").attr("class", "hs-num").attr("y", 2.4)
          .attr("text-anchor", "middle").text(sc);
      }
    });
  }

  function incidentCoreSet() {
    const core = new Set();
    if (statsData && statsData.nodes) {
      Object.entries(statsData.nodes).forEach(([id, s]) => {
        if (!s || !NODE_BY_ID.has(id)) return;
        if ((s.alerts > 0) || (s.restarts > 0) || s.ready === "degraded" || s.ready === "down") core.add(id);
      });
    }
    return core;
  }
  function applyIncidentClasses() {
    const on = incidentMode && statsAvailable === true;
    modeRoot.classList.toggle("incident", on);
    if (!on) {
      gNodes.selectAll(".node").classed("incident-faded", false).classed("incident-core", false);
      gLinks.selectAll(".link").classed("incident-faded", false);
      gClusters.selectAll(".cluster").classed("incident-dim", false);
      return;
    }
    const core = incidentCoreSet();
    const lit = new Set(core);
    ALL_EDGES.forEach(e => {        // 1-hop neighbors stay lit for context
      if (core.has(e.src)) lit.add(e.dst);
      if (core.has(e.dst)) lit.add(e.src);
    });
    const dispLit  = d => d.disp === "super" ? (d.members || []).some(id => lit.has(id)) : lit.has(d.id);
    const dispCore = d => d.disp === "super" ? (d.members || []).some(id => core.has(id)) : core.has(d.id);
    const litIds = new Set();
    gNodes.selectAll(".node").each(d => { if (dispLit(d)) litIds.add(d.id); });
    gNodes.selectAll(".node")
      .classed("incident-faded", d => !dispLit(d))
      .classed("incident-core", dispCore);
    gLinks.selectAll(".link").classed("incident-faded", l => !(litIds.has(l.v) && litIds.has(l.w)));
    gClusters.selectAll(".cluster").classed("incident-dim", true);
  }
  function syncIncidentToggle() {
    const c = byId("chk-incident");
    if (c) c.checked = incidentMode;
  }
  bindControl("#chk-incident", "change", function () {
    incidentMode = this.checked;
    applyIncidentClasses();
    scheduleHashUpdate();
    toast(incidentMode ? "<b>incident mode</b> — healthy graph dimmed" : "incident mode <b>off</b>");
  });

  function updateLiveMeta() {
    const el = byId("live-meta");
    if (!el || !statsData) return;
    const vals = Object.values(statsData.nodes || {}).filter(Boolean);
    const alerts = vals.reduce((a, s) => a + (s.alerts || 0), 0);
    const restarts = vals.reduce((a, s) => a + (s.restarts || 0), 0);
    const bad = vals.filter(s => s.ready === "down" || s.ready === "degraded").length;
    el.innerHTML = `${vals.length} workloads tracked`
      + (alerts ? ` · <b>${alerts}</b> alert${alerts === 1 ? "" : "s"} firing` : "")
      + (restarts ? ` · ⟳ ${restarts} restarts` : "")
      + (bad ? ` · <b>${bad}</b> not ready` : "")
      + `<br/>updated ${new Date().toLocaleTimeString()}`;
  }

  function disableStats() {
    statsAvailable = false;
    stopStatsPolling();
    statsData = null;
    incidentMode = false;
    syncIncidentToggle();
    const sec = byId("live-section");
    if (sec) sec.hidden = true;
    gNodes.selectAll("g.status").remove();
    applyIncidentClasses();
  }
  async function pollStats() {
    try {
      const r = await requestData("stats");
      if (signal.aborted) return;
      if (r.status === 404) { disableStats(); return; }      // endpoint not there: feature off
      if (!r.ok) throw new Error("HTTP " + r.status);
      const data = await r.json();
      if (signal.aborted) return;
      if (!data || typeof data.nodes !== "object") throw new Error("malformed /api/stats payload");
      statsData = data;
      if (statsAvailable !== true) {
        statsAvailable = true;
        const sec = byId("live-section");
        if (sec) sec.hidden = false;
        syncIncidentToggle();
      }
      paintStatusBadges();
      applyIncidentClasses();
      updateLiveMeta();
      refreshOpenDetails();
    } catch {
      /* transient failure (backend restarting, network blip): keep the last
         good snapshot painted and keep polling — never surface an error */
    }
  }
  function startStatsPolling() {
    if (!apiDirectory || statsAvailable === false || statsTimer) return;
    pollStats();
    statsTimer = setInterval(pollStats, STATS_INTERVAL);
  }
  function stopStatsPolling() {
    if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  }
  listen(document, "visibilitychange", () => {
    if (document.hidden) stopStatsPolling(); else startStatsPolling();
  });

  /* --------------------- BLAST RADIUS (TALOS-gsgh.24) -----------------------
     "What breaks if this dies": reverse-BFS over the dependency edges —
     owns-db / depends-on / talks-to point dependent → dependency (so they are
     walked in reverse), serves points provider → consumer (walked forward).
     Pure frontend traversal over ALL_EDGES; everything else dims and the rail
     shows the ordered impact list grouped by hop distance. ------------------ */
  let blastInfo = null;          // { root, level: Map(id -> hop) }

  function computeImpact(rootId) {
    const dependentsOf = new Map();   // dependency id -> Set(dependent ids)
    ALL_EDGES.forEach(e => {
      let dependent, dependency;
      if (e.kind === "owns-db" || e.kind === "owns-volume"
          || e.kind === "depends-on" || e.kind === "talks-to") {
        dependent = e.src; dependency = e.dst;      // a dead PVC breaks its owner
      } else if (e.kind === "serves") {
        dependent = e.dst; dependency = e.src;
      } else return;
      if (!dependentsOf.has(dependency)) dependentsOf.set(dependency, new Set());
      dependentsOf.get(dependency).add(dependent);
    });
    const level = new Map([[rootId, 0]]);
    const q = [rootId];
    while (q.length) {
      const cur = q.shift();
      (dependentsOf.get(cur) || []).forEach(dep => {
        if (!level.has(dep)) { level.set(dep, level.get(cur) + 1); q.push(dep); }
      });
    }
    level.delete(rootId);
    return level;
  }

  function applyBlastClasses() {
    if (!blastInfo) {
      gNodes.selectAll(".node").classed("blast-faded", false)
        .classed("blast-hit", false).classed("blast-root", false);
      gLinks.selectAll(".link").classed("blast-faded", false);
      gClusters.selectAll(".cluster").classed("blast-dim", false);
      return;
    }
    const set = new Set([blastInfo.root, ...blastInfo.level.keys()]);
    const inSet  = d => d.disp === "super" ? (d.members || []).some(id => set.has(id)) : set.has(d.id);
    const isRoot = d => d.disp === "super" ? (d.members || []).includes(blastInfo.root) : d.id === blastInfo.root;
    const ids = new Set();
    gNodes.selectAll(".node").each(d => { if (inSet(d)) ids.add(d.id); });
    gNodes.selectAll(".node")
      .classed("blast-faded", d => !inSet(d))
      .classed("blast-hit", d => inSet(d) && !isRoot(d))
      .classed("blast-root", isRoot);
    gLinks.selectAll(".link").classed("blast-faded", l => !(ids.has(l.v) && ids.has(l.w)));
    gClusters.selectAll(".cluster").classed("blast-dim", true);
  }

  function buildImpactHtml(n, level) {
    const out = [];
    out.push(`<div class="dt-name"><span class="dt-kind-dot" style="background:#f87171;box-shadow:0 0 10px #f87171"></span>⚡ blast radius</div>`);
    out.push(`<div class="dt-id">if <b>${escHtml(n.name || n.id)}</b> dies…</div>`);
    out.push(`<button class="dt-impact clear" id="${shell.id("dt-blast-clear")}">✕ clear blast radius</button>`);
    const byHop = new Map();
    level.forEach((hop, id) => {
      if (!byHop.has(hop)) byHop.set(hop, []);
      byHop.get(hop).push(id);
    });
    if (!byHop.size) {
      out.push(`<div class="dt-section"><div class="dt-empty">nothing depends on this node — the blast radius is just itself.</div></div>`);
    } else {
      out.push(`<div class="dt-section"><div class="dt-label">impact — ${level.size} node${level.size === 1 ? "" : "s"} break</div>`);
      [...byHop.keys()].sort((a, b) => a - b).forEach(hop => {
        const nodes = byHop.get(hop).map(id => NODE_BY_ID.get(id)).filter(Boolean)
          .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
        out.push(`<div class="dt-hop-head">${hop === 1 ? "◉ directly broken" : "○ cascade · " + hop + " hops"} (${nodes.length})</div>`);
        out.push(nodes.map(x => dtNodeRow(x, x.kind === "Database" ? "db · " + engineOf(x)
          : (x.namespace || x.group || x.kind))).join(""));
      });
      out.push(`</div>`);
    }
    out.push(`<div class="dt-section"><div class="dt-empty">traversal: owns-db⁻¹ · owns-volume⁻¹ · depends-on⁻¹ · talks-to⁻¹ · serves — everything that relied on it, transitively.</div></div>`);
    return out.join("");
  }

  function enterBlast(id) {
    const n = NODE_BY_ID.get(id);
    if (!n) return;
    blastInfo = { root: id, level: computeImpact(id) };
    selectedDetailsId = id;
    detailsMode = "impact";
    detailsBody.innerHTML = buildImpactHtml(n, blastInfo.level);
    detailsEl.hidden = false;
    modeRoot.classList.add("details-open");
    detailsEl.scrollTop = 0;
    updateDetailsSelection();
    applyBlastClasses();
    scheduleHashUpdate();
  }
  function clearBlast() {
    if (!blastInfo) return;
    blastInfo = null;
    applyBlastClasses();
  }

  /* ------------------------ DEEP LINKS (TALOS-gsgh.24) ----------------------
     location.hash carries the focused node plus the saved-view-ish state
     (toggles, grouping mode, collapse set, hidden set, absorb, docks, incident
     + netdiff) — the snapshotState/applyState serialization minus the camera
     and manual pins, base64url-encoded. replaceState keeps history clean. --- */
  const HASH_PREFIX = "#v=";
  let applyingHash = false, hashTimer = null;

  function currentHashState() {
    const s = snapshotState();
    delete s.transform;           // camera + pins stay out: the layout re-fits
    delete s.manualPos;
    delete s.manualGroupPos;
    s.sel = selectedDetailsId;
    return s;
  }
  function encodeHashState(obj) {
    return HASH_PREFIX + btoa(unescape(encodeURIComponent(JSON.stringify(obj))))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function decodeHashState(h) {
    if (!h || !h.startsWith(HASH_PREFIX)) return null;
    try {
      let b = h.slice(HASH_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/");
      while (b.length % 4) b += "=";
      const s = JSON.parse(decodeURIComponent(escape(atob(b))));
      return s && typeof s === "object" ? s : null;
    } catch { return null; }
  }
  function scheduleHashUpdate() {
    if (mount || signal.aborted || applyingHash) return;
    cancelDelay(hashTimer);
    hashTimer = delay(() => {
      try { history.replaceState(null, "", encodeHashState(currentHashState())); }
      catch { /* history API unavailable (sandboxed iframe) — deep links off */ }
    }, 200);
  }
  function applyHashState(s) {
    applyingHash = true;
    try {
      applyState(s);              // grouping, toggles, collapse/hidden, absorb, docks
      if (s.sel && NODE_BY_ID.has(s.sel)) openDetails(s.sel);
    } finally {
      applyingHash = false;
    }
    scheduleHashUpdate();
  }
  if (!mount) listen(window, "hashchange", () => {
    const s = decodeHashState(location.hash);
    if (s) applyHashState(s);
  });
  const copyLink = byId("btn-copy-link");
  const initialCopyLinkHidden = copyLink?.hidden;
  if (mount && copyLink) copyLink.hidden = true;
  if (!mount) bindControl("#btn-copy-link", "click", async () => {
    const url = location.origin + location.pathname + location.search
      + encodeHashState(currentHashState());
    try {
      await navigator.clipboard.writeText(url);
      toast("deep link <b>copied</b> — selection + toggles travel with it");
    } catch {
      if (signal.aborted) return;
      history.replaceState(null, "", encodeHashState(currentHashState()));
      toast("clipboard blocked — the <b>address bar</b> URL is the deep link");
    }
  });

  /* =================== HEALTH SCORE ROLL-UP (TALOS-gsgh.26) ==================
     Composite per-node health from the SAME /api/stats payload the badges use:
     ready state + restarts + alerts → 0-100 (good ≥80 / warn ≥50 / bad). Pure
     frontend; the ring disappears with the stats feature (404). Collapsed
     super-cards average the scores of the members that have stats. */
  function healthScoreOf(s) {
    if (!s) return null;
    let score = 100;
    if (s.ready === "degraded") score -= 30;
    else if (s.ready === "down") score -= 60;
    score -= Math.min(25, (s.restarts || 0) * 5);
    score -= Math.min(45, (s.alerts || 0) * 15);
    return Math.max(0, Math.round(score));
  }
  const healthClass = sc => sc >= 80 ? "good" : sc >= 50 ? "warn" : "bad";
  function healthScoreAgg(d) {
    if (d.disp === "super") {
      const scores = (d.members || []).map(id => healthScoreOf(statOf(id))).filter(x => x != null);
      return scores.length ? Math.round(d3.mean(scores)) : null;
    }
    return healthScoreOf(statOf(d.id));
  }

  /* ==================== EXPOSURE OVERLAY (TALOS-gsgh.26) =====================
     node.attrs.exposure: "public"|"sso"|"lan"|"internal". A toggle recolors the
     middle-tier cards by exposure tier — "what is internet-reachable" at a
     glance — with a legend block. Built defensively: the toggle + legend only
     exist when at least one app-like node actually carries the attr (absent
     until the backend lands it); nodes missing the attr count as "internal".
     Collapsed super-cards take the WORST (most exposed) tier of their members. */
  const EXPOSURE_TIERS = ["public", "sso", "lan", "internal"];
  const EXPOSURE_RANK = { public: 4, sso: 3, lan: 2, internal: 1 };
  const EXPOSURE_LABEL = {
    public: "internet-reachable", sso: "auth-gated (SSO)",
    lan: "LAN only", internal: "cluster-internal"
  };
  const exposureOf = n => {
    const orig = NODE_BY_ID.get(n.id) || n;
    const e = String((orig.attrs && orig.attrs.exposure) || "").toLowerCase();
    return EXPOSURE_RANK[e] ? e : "internal";
  };
  const EXPOSURE_ANY = APPS.some(n =>
    n.attrs && EXPOSURE_RANK[String(n.attrs.exposure || "").toLowerCase()]);
  let exposureOn = false;

  function syncExposureToggle() {
    const c = byId("chk-exposure");
    if (c) c.checked = exposureOn;
  }
  function applyExposureClasses() {
    const on = exposureOn && EXPOSURE_ANY;
    modeRoot.classList.toggle("exposure", on);
    const leg = byId("legend-exposure");
    if (leg) leg.hidden = !on;
    gNodes.selectAll(".node").each(function (d) {
      const g = d3.select(this);
      EXPOSURE_TIERS.forEach(t => g.classed("exp-" + t, false));
      if (!on) return;
      let tier = null;
      if (d.disp === "super") {
        (d.members || []).forEach(id => {
          const m = NODE_BY_ID.get(id);
          if (!m || !APPLIKE(m.kind)) return;
          const t = exposureOf(m);
          if (!tier || EXPOSURE_RANK[t] > EXPOSURE_RANK[tier]) tier = t;
        });
      } else if (CARD_DISP.has(d.disp)) {
        tier = exposureOf(d);
      }
      if (tier) g.classed("exp-" + tier, true);
    });
  }
  function setExposure(on) {
    exposureOn = !!on && EXPOSURE_ANY;
    syncExposureToggle();
    applyExposureClasses();
    scheduleHashUpdate();
  }
  (function injectExposureUI() {
    if (!EXPOSURE_ANY) return;      // data contract absent — feature invisible
    const ref = query('#controls input[data-edge="owns-db"]');
    const edgeSection = ref && ref.closest(".panel-section");
    if (edgeSection) {
      const sec = document.createElement("div");
      sec.className = "panel-section";
      sec.innerHTML = `<div class="panel-label">overlays</div>`
        + `<label class="toggle" title="color App cards by exposure tier — public (internet-reachable) / sso (auth-gated) / lan / internal">`
        + `<input type="checkbox" id="${shell.id("chk-exposure")}" />`
        + `<span class="swatch sw-exposure"></span>exposure tiers</label>`;
      edgeSection.parentNode.insertBefore(sec, edgeSection.nextSibling);
      injectedElements.add(sec);
      sec.querySelector("input").addEventListener("change", function () {
        setExposure(this.checked);
        toast(this.checked
          ? "<b>exposure overlay</b> — red = internet-reachable, green = SSO-gated"
          : "exposure overlay <b>off</b>");
      });
    }
    const legend = byId("legend");
    if (legend) {
      const d = document.createElement("div");
      d.id = shell.id("legend-exposure");
      d.hidden = true;
      d.innerHTML = `<div class="panel-label exp-label">exposure tiers</div>`
        + EXPOSURE_TIERS.map(t =>
            `<div class="legend-row"><span class="exp-swatch exp-sw-${t}"></span>${t} `
            + `<span class="legend-note">${EXPOSURE_LABEL[t]}</span></div>`).join("");
      legend.appendChild(d);
      injectedElements.add(d);
    }
  })();

  /* =============== DRAGGABLE FLOATING PANELS (TALOS-gsgh.28) =================
     The floating chrome (controls, legend, top-talkers) can be repositioned by
     its ⠿ handle so it never blocks the graph. Positions clamp to the viewport,
     persist in localStorage, ride along in saved views + deep links, and reset
     via the "reset panels" button. Panel drag happens entirely in HTML on top
     of the SVG, so it can never pan the canvas; a panel that was never moved
     keeps ALL default CSS behavior (details-rail slide-aside, clean-screenshot
     hiding — opacity-based, so moved panels still hide too). */
  const PANEL_IDS = ["controls", "legend", "talkers"];
  const panelPos = new Map();      // panel id -> {x,y} viewport px (top-left)

  function loadPanelStore() {
    return readStore("panels", panelKey);
  }
  function savePanelStore() {
    const o = {};
    panelPos.forEach((p, id) => { o[id] = p; });
    writeStore("panels", panelKey, o);
  }
  function panelPosSnapshot() {
    const o = {};
    panelPos.forEach((p, id) => { o[id] = { x: p.x, y: p.y }; });
    return o;
  }
  function clampPanel(el, x, y) {
    const w = el.offsetWidth || 0, h = el.offsetHeight || 0;
    if (w) x = Math.min(Math.max(4, x), Math.max(4, W - w - 4));
    if (h) y = Math.min(Math.max(4, y), Math.max(4, H - h - 4));
    return { x, y };
  }
  function placePanel(id, x, y) {
    const el = byId(id);
    if (!el) return;
    const p = clampPanel(el, x, y);
    panelPos.set(id, p);
    el.style.left = p.x + "px";
    el.style.top = p.y + "px";
    el.style.right = "auto";
    el.style.bottom = "auto";
    el.classList.add("panel-moved");
  }
  function unplacePanel(id) {
    const el = byId(id);
    if (!el) return;
    el.style.left = el.style.top = el.style.right = el.style.bottom = "";
    el.classList.remove("panel-moved");
    panelPos.delete(id);
  }
  function resetPanelPositions({ quiet = false } = {}) {
    PANEL_IDS.forEach(unplacePanel);
    if (panelKey) { try { localStorage.removeItem(panelKey); } catch { /* storage off */ } }
    else memory.delete("panels");
    if (!quiet) toast("panel positions <b>reset</b>");
  }
  function applyPanelPositions(o) {
    if (!o || typeof o !== "object") return;
    PANEL_IDS.forEach(id => {
      const p = o[id];
      if (p && isFinite(+p.x) && isFinite(+p.y)) placePanel(id, +p.x, +p.y);
      else unplacePanel(id);
    });
    savePanelStore();
  }
  (function wirePanelDrag() {
    PANEL_IDS.forEach(id => {
      const el = byId(id);
      const handle = el && el.querySelector(".drag-handle");
      if (!handle) return;
      listen(handle, "pointerdown", ev => {
        ev.preventDefault();
        ev.stopPropagation();
        closeCtx();
        const r = el.getBoundingClientRect();
        const offX = ev.clientX - r.left, offY = ev.clientY - r.top;
        try { handle.setPointerCapture(ev.pointerId); } catch { /* old browser */ }
        modeRoot.classList.add("panel-dragging");
        const move = mv => {
          const origin = viewportOrigin();
          placePanel(id, mv.clientX - origin.left - offX, mv.clientY - origin.top - offY);
        };
        const up = () => {
          handle.removeEventListener("pointermove", move);
          handle.removeEventListener("pointerup", up);
          handle.removeEventListener("pointercancel", up);
          modeRoot.classList.remove("panel-dragging");
          savePanelStore();
          scheduleHashUpdate();     // panel spots travel with the deep link
        };
        listen(handle, "pointermove", move);
        listen(handle, "pointerup", up);
        listen(handle, "pointercancel", up);
      });
      listen(handle, "click", ev => ev.stopPropagation());
    });
    const resetBtn = byId("btn-reset-panels");
    if (resetBtn) listen(resetBtn, "click", ev => {
      ev.stopPropagation();
      resetPanelPositions();
      scheduleHashUpdate();
    });
    applyPanelPositions(loadPanelStore());   // restore persisted spots

  })();

  /* =================== TOUR / PRESENTATION MODE (TALOS-gsgh.26) ==============
     A scripted walkthrough: smooth camera transitions + a caption per stop,
     next/prev/auto-play. Steps come from the saved views when there are at
     least two (each view = one stop, captioned by its name), otherwise from a
     default sequence: full-system overview → the biggest app clusters → the
     GitOps hub → the busiest hubble conversation. Pre-tour state is
     snapshotted and restored on exit when steps mutate state. */
  const tourEl = byId("tour");
  const tourCaptionEl = byId("tour-caption");
  const tourSubEl = byId("tour-sub");
  const tourStepEl = byId("tour-step");
  const TOUR_DWELL = 5000;
  let tourState = null;            // { steps, i, playing, timer, before }

  function tourActive() { return !!tourState; }

  function zoomToBBox(x0, y0, x1, y1, { pad = 80, dur = 900, maxK = 1.7 } = {}) {
    const w = x1 - x0, h = y1 - y0;
    if (!(w > 0) || !(h > 0)) { zoomToFit(dur); return; }
    const k = Math.min((W - 160) / (w + pad * 2), (H - 200) / (h + pad * 2), maxK);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    svg.transition().duration(dur)
      .call(zoom.transform, d3.zoomIdentity.translate(W / 2 - cx * k, H / 2 - cy * k).scale(k));
  }
  function focusGroupStep(g) {
    const cl = (lastClusters || []).find(c => c.group === g);
    if (cl) { zoomToBBox(cl.x - cl.w / 2, cl.y - cl.h / 2, cl.x + cl.w / 2, cl.y + cl.h / 2); return; }
    const sup = lastDisp && lastDisp.nodeById.get("group:" + g);   // collapsed
    if (sup) zoomToBBox(sup.x - sup.w / 2, sup.y - sup.h / 2, sup.x + sup.w / 2, sup.y + sup.h / 2, { pad: 170 });
    else zoomToFit(800);
  }
  function focusNodeStep(id) {
    const n = lastDisp && lastDisp.nodeById.get(id);
    if (n) zoomToBBox(n.x - n.w / 2, n.y - n.h / 2, n.x + n.w / 2, n.y + n.h / 2, { pad: 240, maxK: 1.4 });
    else zoomToFit(800);
  }
  function buildTourSteps() {
    const views = loadViewStore();
    const names = Object.keys(views).sort();
    if (names.length >= 2) {
      return names.map(nm => ({
        caption: nm, sub: "saved view", mutates: true,
        go: () => applyState(views[nm])
      }));
    }
    const steps = [{
      caption: "the whole system on one canvas",
      sub: `${REPOS.length} repos → ${APPS.length} apps → ${DBS.length} databases · dual GitOps`,
      go: () => zoomToFit(900)
    }];
    [...groupMembers.entries()]
      .filter(([g, mem]) => g !== "standalone" && mem.length >= 2)
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 6)
      .forEach(([g, mem]) => steps.push({
        caption: `the ${g} stack`,
        sub: `${mem.length} apps clustered by ${groupingMode === "node" ? "physical node" : "group"}`,
        go: () => focusGroupStep(g)
      }));
    if (HUB) steps.push({
      caption: `${repoShortName(HUB)} — the GitOps hub`,
      sub: `Flux deploys ${HUB_DEPLOYS} apps from this one repo`,
      go: () => focusNodeStep(HUB_ID)
    });
    if (FLOW_EDGES.length) {
      const top = FLOW_EDGES.slice().sort((a, b) => flowsOf(b) - flowsOf(a))[0];
      const s = NODE_BY_ID.get(top.src), t = NODE_BY_ID.get(top.dst);
      if (s && t) steps.push({
        caption: `busiest conversation: ${s.name || s.id} → ${t.name || t.id}`,
        sub: `${fmtFlows(flowsOf(top))} hubble flows observed`,
        go: () => { setEdge("talks-to", true); focusNodeStep(top.src); }
      });
    }
    return steps;
  }
  function tourRender() {
    if (!tourState) return;
    const st = tourState.steps[tourState.i];
    tourCaptionEl.textContent = st.caption;
    tourSubEl.textContent = st.sub || "";
    tourStepEl.textContent = `${tourState.i + 1} / ${tourState.steps.length}`
      + (tourState.playing ? " · auto" : "");
    byId("tour-play").textContent = tourState.playing ? "⏸" : "▶";
  }
  function tourSchedule() {
    if (!tourState) return;
    cancelDelay(tourState.timer);
    if (!tourState.playing) return;
    tourState.timer = delay(() => {
      if (!tourState) return;
      if (tourState.i >= tourState.steps.length - 1) {
        tourState.playing = false;   // stop at the end — no surprise loop
        tourRender();
        return;
      }
      tourGo(tourState.i + 1);
    }, TOUR_DWELL);
  }
  function tourGo(i) {
    if (!tourState) return;
    const n = tourState.steps.length;
    tourState.i = ((i % n) + n) % n;
    closeCtx();
    try { tourState.steps[tourState.i].go(); }
    catch (e) { console.warn("tour step failed:", e); }
    tourRender();
    tourSchedule();
  }
  function startTour() {
    if (tourState) { exitTour(); return; }
    const steps = buildTourSteps();
    if (!steps.length) { toast("nothing to tour yet"); return; }
    closeDetails();
    closeCtx();
    tourState = {
      steps, i: 0, playing: true, timer: null,
      before: steps.some(s => s.mutates) ? snapshotState() : null
    };
    tourEl.hidden = false;
    modeRoot.classList.add("touring");
    tourGo(0);
    toast(`<b>tour</b> — ${steps.length} stops · ‹ › to step · Esc exits`);
  }
  function exitTour() {
    if (!tourState) return;
    cancelDelay(tourState.timer);
    const before = tourState.before;
    tourState = null;
    tourEl.hidden = true;
    modeRoot.classList.remove("touring");
    if (before) applyState(before); else zoomToFit(700);
  }
  (function wireTour() {
    const on = (id, fn) => {
      const el = byId(id);
      if (el) listen(el, "click", ev => { ev.stopPropagation(); fn(); });
    };
    on("btn-tour", startTour);
    on("tour-exit", exitTour);
    on("tour-prev", () => { if (tourState) { tourState.playing = false; tourGo(tourState.i - 1); } });
    on("tour-next", () => { if (tourState) { tourState.playing = false; tourGo(tourState.i + 1); } });
    on("tour-play", () => {
      if (!tourState) return;
      tourState.playing = !tourState.playing;
      tourRender();
      tourSchedule();
    });
  })();

  /* ================ EVENT / LOG TAILS IN THE SIDEBAR (TALOS-gsgh.26) =========
     GET /api/logs?node=<id> — fetched lazily on node select, cached ~30s per
     node, rendered as a collapsible "recent events / logs" section in the rail.
     Shape: { events:[{reason,message,type,ageSeconds}], logs:[{ts,level,line}] }.
     The first 404 marks the endpoint absent and the section never renders —
     graceful against the static snapshot / an older backend. */
  let logsAvailable = null;        // null unknown · true live · false absent
  const logsCache = new Map();     // node id -> {at,events,logs} | {loading:true}
  const logsOpenFor = new Set();   // node ids whose section the user expanded
  const LOGS_TTL = 30000;
  const logsRelevant = n => APPLIKE(n.kind) || n.kind === "Database";

  function fmtAge(sec) {
    sec = +sec;
    if (!isFinite(sec) || sec < 0) return "";
    if (sec < 60) return Math.round(sec) + "s";
    if (sec < 3600) return Math.round(sec / 60) + "m";
    if (sec < 86400) return Math.round(sec / 3600) + "h";
    return Math.round(sec / 86400) + "d";
  }
  function requestLogs(id) {
    if (!apiDirectory || logsAvailable === false) return;
    const n = NODE_BY_ID.get(id);
    if (!n || !logsRelevant(n)) return;
    const c = logsCache.get(id);
    if (c && (c.loading || Date.now() - c.at < LOGS_TTL)) return;
    logsCache.set(id, { loading: true });
    requestData("logs?node=" + encodeURIComponent(id))
      .then(r => {
        if (signal.aborted) return null;
        if (r.status === 404) {      // endpoint not there: feature off for good
          logsAvailable = false;
          logsCache.clear();
          refreshOpenDetails();
          return null;
        }
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(data => {
        if (signal.aborted || !data) return;
        logsAvailable = true;
        logsCache.set(id, {
          at: Date.now(),
          events: Array.isArray(data.events) ? data.events : [],
          logs: Array.isArray(data.logs) ? data.logs : []
        });
        refreshOpenDetails();
      })
      .catch(() => { logsCache.delete(id); });   // transient — retry on next open
  }
  function logsSectionHtml(n) {
    if (logsAvailable === false || !logsRelevant(n)) return "";
    const c = logsCache.get(n.id);
    if (!c) return "";               // never requested (endpoint still unknown)
    const open = logsOpenFor.has(n.id) ? " open" : "";
    let body;
    if (c.loading) {
      body = `<div class="dt-empty">loading…</div>`;
    } else {
      const ev = (c.events || []).slice(0, 8).map(e => {
        const warn = String(e.type || "").toLowerCase() === "warning";
        return `<div class="dt-event${warn ? " warn" : ""}">`
          + `<span class="rsn">${escHtml(e.reason || "event")}</span>`
          + (e.ageSeconds != null ? `<span class="age">${escHtml(fmtAge(e.ageSeconds))} ago</span>` : "")
          + (e.message ? `<div class="msg">${escHtml(e.message)}</div>` : "")
          + `</div>`;
      }).join("");
      const lg = (c.logs || []).slice(0, 12).map(l => {
        const lvl = String(l.level || "info").toLowerCase();
        const cls = /err|fatal|crit/.test(lvl) ? "err" : /warn/.test(lvl) ? "warn" : "info";
        return `<div class="dt-logline ${cls}"><span class="lvl">${escHtml(lvl)}</span>`
          + `${escHtml(l.line || "")}</div>`;
      }).join("");
      body = (ev ? `<div class="dt-logs-head">events (${(c.events || []).length})</div>` + ev : "")
        + (lg ? `<div class="dt-logs-head">error logs (${(c.logs || []).length})</div>` + lg : "");
      if (!body) body = `<div class="dt-empty">no recent events or error logs</div>`;
    }
    return `<details class="dt-logs" data-logs="${escAttr(n.id)}"${open}>`
      + `<summary class="dt-label">recent events / logs</summary>${body}</details>`;
  }
  /* remember the expand state across the 20s stats re-render (toggle doesn't
     bubble — listen in capture phase) */
  listen(detailsBody, "toggle", ev => {
    const det = ev.target && ev.target.closest && ev.target.closest("details[data-logs]");
    if (!det) return;
    const id = det.getAttribute("data-logs");
    if (det.open) logsOpenFor.add(id); else logsOpenFor.delete(id);
  }, true);

  /* -------------------------------- BOOT ----------------------------------- */
  const bootHashState = mount ? null : decodeHashState(location.hash);
  if (bootHashState) applyHashState(bootHashState);
  else render({ fit: true });
  if (resizeObserver) resizeObserver.observe(mount);
  else listen(window, "resize", resize);
  startStatsPolling();            // lazy live-status layer; 404 hides the feature

  function destroy() {
    if (signal.aborted) return;
    lifetime.abort();
    resizeObserver?.disconnect();
    stopStatsPolling();
    for (const timer of timeouts) clearTimeout(timer);
    timeouts.clear();
    for (const url of downloadUrls) URL.revokeObjectURL(url);
    downloadUrls.clear();
    for (const selection of controlSelections) selection.on(".systemGraph", null);
    controlSelections.length = 0;
    for (const [namespace, view] of activeMouseGestures) {
      d3.select(view).on("." + namespace, null);
      d3.dragEnable(view);
    }
    activeMouseGestures.clear();
    svg.interrupt().on(".zoom", null).on(".systemGraph", null);
    root.selectAll("*").interrupt();
    svg.property("__zoom", null).property("__zooming", null)
      .attr("viewBox", initialViewBox).attr("style", initialSvgStyle).attr("tabindex", initialTabIndex);
    root.remove();
    defs.remove();
    for (const element of injectedElements) element.remove();
    injectedElements.clear();

    settleModal(null);
    closeCtx();
    setActiveView("graph");
    groupingMode = "group";
    syncGroupingToggle();
    detailsEl.hidden = true;
    searchResults.hidden = true;
    tourEl.hidden = true;
    tourState = null;
    hiddenSection.hidden = true;
    for (const id of ["live-section", "talkers"]) {
      const panel = byId(id);
      if (panel) panel.hidden = true;
    }
    for (const element of [detailsBody, docsContent, searchResults, toastsEl, hiddenListEl,
      byId("talkers-list")]) element?.replaceChildren();
    for (const [input, checked, indeterminate] of initialCheckboxes) {
      input.checked = checked;
      input.indeterminate = indeterminate;
    }
    for (const mode of bodyModes) modeRoot.classList.toggle(mode, initialBodyModes.includes(mode));
    if (mount && copyLink) copyLink.hidden = initialCopyLinkHidden;
    shell.restore();
  }

  return {
    destroy,
    setCoalesce: (...args) => { if (!signal.aborted) setCoalesce(...args); },
    setAbsorb: (...args) => { if (!signal.aborted) setAbsorb(...args); },
    setEdge: (...args) => { if (!signal.aborted) setEdge(...args); },
    setGroupingMode: (...args) => { if (!signal.aborted) setGroupingMode(...args); },
    toggleGroup: (...args) => { if (!signal.aborted) toggleGroup(...args); },
  };
}
