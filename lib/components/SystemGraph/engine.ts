// @ts-nocheck
/* ============================================================================
   SystemGraph engine — ported from the standalone system-graph D3 app
   (system-graph/demo/app.js, TALOS-gsgh.17 backport).

   This is an ENCAPSULATION of the proven vanilla-JS engine, not a rewrite. The
   layout/interaction logic is byte-for-byte the original; the only changes are:
     * data / icons / colors / schema come from `options` (not window globals),
     * every DOM lookup is scoped to the component `root` (not document-level
       ids), so multiple instances coexist and nothing touches document.body,
     * resize is a ResizeObserver on the root (not window),
     * listeners are tracked and removed by destroy().

   @ts-nocheck: the body is the original loosely-typed engine; the public
   surface (createSystemGraphEngine's signature + ./types) is fully typed.
   ========================================================================== */
import * as d3 from "d3";
import type { SystemGraphEngineOptions, SystemGraphEngineHandle } from "./types";

/**
 * Mount the system-graph engine into `root` (which must already contain the
 * template chrome — see ./template `buildTemplate`). Returns a handle to
 * re-render or tear down.
 */
export function createSystemGraphEngine(
  root: HTMLElement,
  options: SystemGraphEngineOptions
): SystemGraphEngineHandle {
  /* ============================================================================
   catalyst ∷ system-graph — layered architecture diagram
   Flow: Repos (left) → Apps clustered by group (middle) → Databases (right).
   Deterministic 3-tier layered layout with masonry-packed group clusters;
   barycenter-ordered side tiers; Sankey-style edges.
   Real cluster data injected via data/graph.js (window.CATALYST_GRAPH).
   ========================================================================== */

  /* ------------------------------- DATA LOAD ------------------------------- */
  const GRAPH =
    options.data && options.data.nodes ? options.data : { meta: {}, nodes: {}, edges: [] };

  /* --- component scoping helpers (added by the catalyst-ui port) --- */
  const ICON_BASE = options.iconBasePath || "";
  const resolveIcon = href =>
    !href || /^(https?:|data:|\/)/i.test(href) ? href : ICON_BASE + href;
  const byId = id => root.querySelector(`[id="${id}"]`);
  const _cleanups = [];
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    _cleanups.push(() => target.removeEventListener(type, fn, opts));
  };

  const KIND_COLOR = Object.assign(
    {
      App: "#22d3ee",
      Database: "#ff2bd6",
      Repo: "#fbbf24",
      Group: "#a78bfa",
      Cloud: "#ff9e2c",
      VM: "#6d9af6",
    },
    (options.config && options.config.kindColors) || {}
  );
  const EDGE_COLOR = Object.assign(
    { "deployed-from": "#fbbf24", "owns-db": "#ff2bd6", netpol: "#fb7185", "talks-to": "#67e8f9" },
    (options.config && options.config.edgeColors) || {}
  );

  const ALL_NODES = Object.values(GRAPH.nodes).map(n => ({ ...n }));
  const NODE_BY_ID = new Map(ALL_NODES.map(n => [n.id, n]));
  const ALL_EDGES = GRAPH.edges.filter(e => NODE_BY_ID.has(e.src) && NODE_BY_ID.has(e.dst));

  const degree = new Map();
  ALL_EDGES.forEach(e => {
    degree.set(e.src, (degree.get(e.src) || 0) + 1);
    degree.set(e.dst, (degree.get(e.dst) || 0) + 1);
  });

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

  const REPOS = ALL_NODES.filter(n => n.kind === "Repo").sort(
    (a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0)
  );
  /* App-like kinds share the middle tier: real Apps, AWS/Crossplane Cloud
   resources and KubeVirt VMs. They group, collapse, absorb, dock and search
   exactly like apps; only the card treatment differs (disp app|cloud|vm). */
  const APPLIKE = k => k === "App" || k === "Cloud" || k === "VM";
  const dispOf = n => (n.kind === "Cloud" ? "cloud" : n.kind === "VM" ? "vm" : "app");
  const CARD_DISP = new Set(["app", "cloud", "vm"]); // middle-tier card display kinds
  const APPS = ALL_NODES.filter(n => APPLIKE(n.kind));
  const CLOUDS = ALL_NODES.filter(n => n.kind === "Cloud");
  const VMS = ALL_NODES.filter(n => n.kind === "VM");
  const DBS = ALL_NODES.filter(n => n.kind === "Database").sort((a, b) =>
    (a.name || a.id).localeCompare(b.name || b.id)
  );
  const HUB = REPOS.find(n => n.id === "talos-homelab") || REPOS[0] || null;
  const HUB_ID = HUB ? HUB.id : null;

  /* Display groups: gethomepage group; singletons pooled as "standalone".
   Bucketing is CASE-INSENSITIVE ("monitoring" and "Monitoring" are one group);
   the rendered label is the canonical casing — title-cased when seen, else the
   most frequent original spelling. */
  const groupKeyOf = n => String(n.group || "").toLowerCase();
  const groupCount = new Map(); // lower key -> member count
  const groupCasings = new Map(); // lower key -> Map(original label -> count)
  APPS.forEach(n => {
    const k = groupKeyOf(n);
    groupCount.set(k, (groupCount.get(k) || 0) + 1);
    if (!groupCasings.has(k)) groupCasings.set(k, new Map());
    const m = groupCasings.get(k);
    m.set(n.group, (m.get(n.group) || 0) + 1);
  });
  const canonicalGroupLabel = new Map(); // lower key -> display label
  groupCasings.forEach((m, k) => {
    let best = null;
    m.forEach((cnt, label) => {
      const cap = /^[A-Z]/.test(label);
      if (
        !best ||
        (cap && !best.cap) ||
        (cap === best.cap && cnt > best.cnt) ||
        (cap === best.cap && cnt === best.cnt && label < best.label)
      ) {
        best = { label, cnt, cap };
      }
    });
    canonicalGroupLabel.set(k, best.label);
  });
  const displayGroup = n =>
    groupCount.get(groupKeyOf(n)) >= 2 ? canonicalGroupLabel.get(groupKeyOf(n)) : "standalone";
  const GROUPS = [...new Set(APPS.map(displayGroup))];
  const groupMembers = new Map(GROUPS.map(g => [g, APPS.filter(a => displayGroup(a) === g)]));

  const collapsed = new Set();
  const hidden = new Set(); // original node ids hidden via context menu
  let absorbDb = false; // databases folded into owner-card chips
  let absorbRepo = false; // repos folded into card chips
  const absorbXorDb = new Set(); // per-node override: flips the global db-absorb
  const absorbXorRepo = new Set(); // per-node override: flips the global repo-absorb
  const effAbsorbDb = id => absorbDb !== absorbXorDb.has(id);
  const effAbsorbRepo = id => absorbRepo !== absorbXorRepo.has(id);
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
    if (e.kind === "owns-db" && effAbsorbDb(e.src)) return true;
    if (e.kind === "deployed-from" && APPLIKE(srcKind) && effAbsorbRepo(e.src)) return true;
    if (e.kind === "deployed-from" && srcKind === "Database" && absorbRepo) return true;
    return false;
  }
  function dockEdge(hostId, nbrId, kind) {
    if (!edgeDock.has(hostId)) edgeDock.set(hostId, new Map());
    edgeDock.get(hostId).set(dockKeyOf(nbrId, kind), { nbrId, kind });
    render({ fit: false });
  }
  function releaseDock(hostId, nbrId, kind) {
    const m = edgeDock.get(hostId);
    if (m) {
      m.delete(dockKeyOf(nbrId, kind));
      if (!m.size) edgeDock.delete(hostId);
    }
    render({ fit: false });
  }
  /* true when the node hosts at least one visible docked neighbor — such a
   node must render standalone so the mini-cards have somewhere to live */
  function hostsDock(id) {
    const m = edgeDock.get(id);
    return !!m && [...m.values()].some(x => !hidden.has(x.nbrId));
  }
  function dockSub(nbr) {
    if (nbr.kind === "Database")
      return (
        "db · " + engineOf(nbr) + (nbr.attrs && nbr.attrs.replicas ? ` ×${nbr.attrs.replicas}` : "")
      );
    if (nbr.kind === "Repo") return "repo · " + repoOrigin(nbr);
    if (nbr.kind === "Cloud") return "cloud · " + ((nbr.attrs && nbr.attrs.region) || "aws");
    if (nbr.kind === "VM")
      return "vm · " + String((nbr.attrs && nbr.attrs.status) || "kubevirt").toLowerCase();
    return "app · " + (nbr.namespace || nbr.group || "");
  }
  function dockedListOf(id) {
    const m = edgeDock.get(id);
    if (!m) return [];
    return [...m.values()]
      .filter(x => !hidden.has(x.nbrId))
      .map(x => {
        const nbr = NODE_BY_ID.get(x.nbrId);
        const icon =
          ICONS.byId[nbr.id] ||
          (nbr.kind === "Database"
            ? DB_ICON(engineOf(nbr))
            : nbr.kind === "Cloud"
              ? SPECIAL.cloud
              : nbr.kind === "VM"
                ? SPECIAL.vm
                : nbr.kind === "Repo"
                  ? nbr.id === HUB_ID
                    ? ICONS.special.hub
                    : repoOrigin(nbr).startsWith("forgejo")
                      ? ICONS.special.forgejo
                      : ICONS.special.github
                  : null) ||
          null;
        return {
          nbrId: x.nbrId,
          kind: x.kind,
          nkind: nbr.kind,
          name: nbr.kind === "Repo" ? repoShortName(nbr) : nbr.name || nbr.id,
          sub: dockSub(nbr),
          icon,
        };
      });
  }
  const manualPos = new Map(); // display node id -> {x,y} pinned by drag / pin
  const manualGroupPos = new Map(); // group -> {x,y} pinned cluster center
  let lastDisp = null,
    lastClusters = null;

  /* Satellite maps for absorb mode. */
  const dbsOfApp = new Map(); // appId -> [db nodes]
  const ownersOfDb = new Map(); // dbId -> [owner app ids]
  const repoOfApp = new Map(); // appId -> repo node
  ALL_EDGES.forEach(e => {
    if (e.kind === "owns-db") {
      const db = NODE_BY_ID.get(e.dst);
      if (!dbsOfApp.has(e.src)) dbsOfApp.set(e.src, []);
      dbsOfApp.get(e.src).push(db);
      if (!ownersOfDb.has(e.dst)) ownersOfDb.set(e.dst, []);
      ownersOfDb.get(e.dst).push(e.src);
    } else if (e.kind === "deployed-from" && APPLIKE(NODE_BY_ID.get(e.src).kind)) {
      repoOfApp.set(e.src, NODE_BY_ID.get(e.dst));
    }
  });
  const repoOfDb = new Map(
    ALL_EDGES.filter(
      e => e.kind === "deployed-from" && NODE_BY_ID.get(e.src).kind === "Database"
    ).map(e => [e.src, NODE_BY_ID.get(e.dst)])
  );

  const appsOfRepo = new Map(); // repoId -> [app ids]
  repoOfApp.forEach((r, appId) => {
    if (!appsOfRepo.has(r.id)) appsOfRepo.set(r.id, []);
    appsOfRepo.get(r.id).push(appId);
  });
  const dbsOfRepo = new Map(); // repoId -> [db ids]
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
    return orig.attrs && orig.attrs.host ? [orig.attrs.host] : [];
  }
  function gitopsChip(n) {
    const g = gitopsOf(n);
    if (!g) return null;
    return g === "flux"
      ? { kind: "flux", text: "flux", icon: FLUX_ICON }
      : { kind: "argo", text: "argo", icon: ARGO_ICON };
  }

  function repoChip(r) {
    return {
      kind: "repo",
      text: repoShortName(r),
      icon:
        (r.id === HUB_ID
          ? ICONS.special.hub
          : repoOrigin(r).startsWith("forgejo")
            ? ICONS.special.forgejo
            : ICONS.special.github) || null,
    };
  }
  function dbChip(db) {
    const r = db.attrs && db.attrs.replicas;
    const sh = engineShort(db);
    return { kind: "db", text: r ? `${sh} ×${r}` : sh, icon: DB_ICON(engineOf(db)) };
  }
  /* new-kind card chips: LoadBalancer VIP, internet-reachable Cloud, VM status */
  const vipChip = n =>
    n.attrs && n.attrs.vip ? { kind: "vip", text: "vip " + n.attrs.vip, icon: null } : null;
  const cloudPublic = n =>
    !!(n.attrs && n.attrs.publicIp) || hostsOf(n).some(h => !/\.talos00$/.test(h));
  const cloudChip = n => (cloudPublic(n) ? { kind: "pub", text: "⇡ internet", icon: null } : null);
  function vmChip(n) {
    const st = String((n.attrs && n.attrs.status) || "unknown");
    return {
      kind: /^running$/i.test(st) ? "vm-run" : "vm-stop",
      text: st.toLowerCase(),
      icon: null,
    };
  }
  const chipWidth = c => 6 + 12 + (c.text ? 4 + c.text.length * 4.8 : 0) + 7;

  /* ------------------------- ICONS + CARD CONTENT -------------------------- */
  const ICONS = options.icons || { byId: {}, special: {} };
  /* Vendored fallbacks keep new kinds rendering even against an older icons.js */
  const SPECIAL = Object.assign(
    {
      cloud: "icons/aws.svg",
      vm: "icons/kubevirt.svg",
      "db-postgres": "icons/postgres.svg",
      "db-dragonfly": "icons/dragonfly.svg",
      "db-clickhouse": "icons/clickhouse.svg",
      "db-minio": "icons/minio.svg",
    },
    ICONS.special
  );
  /* Database engines — attrs.engine: postgres (CNPG default) | dragonfly |
   clickhouse | minio. Unknown or absent engines default to postgres. */
  const ENGINE_SHORT = { postgres: "pg", dragonfly: "dfly", clickhouse: "ch", minio: "minio" };
  const engineOf = n => String((n.attrs && n.attrs.engine) || "postgres").toLowerCase();
  const engineShort = n => ENGINE_SHORT[engineOf(n)] || engineOf(n);
  const DB_ICON = e => SPECIAL["db-" + e] || SPECIAL["db-postgres"] || ICONS.special.db || null;

  const MONO_W = 6.4; // px/char @10.5px JetBrains Mono
  const SUB_W = 5.1; // px/char @8.5px

  const HUB_DEPLOYS = ALL_EDGES.filter(
    e => e.kind === "deployed-from" && e.dst === HUB_ID && NODE_BY_ID.get(e.src).kind === "App"
  ).length;

  function decorate(n) {
    if (n.disp === "app") {
      const orig = NODE_BY_ID.get(n.id);
      n.sub =
        groupKeyOf(orig) !== String(displayGroup(orig)).toLowerCase()
          ? `${n.namespace} · ${n.group}`
          : n.namespace || "";
      const hosts = hostsOf(orig);
      n.hostLines = (hosts.length ? hosts : [n.id]).map(h => ({
        text: "⤷ " + h,
        pub: !/\.talos00$/.test(h),
      }));
      n.icon = ICONS.byId[n.id] || null;
      n.iconSz = 18;
      const hostW = Math.max(...n.hostLines.map(h => h.text.length * SUB_W));
      n.w = 10 + 18 + 7 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W, hostW) + 10;
      n.h = 48 + (n.hostLines.length - 1) * 11;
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
      if (n.disp === "cloud" && at.publicIp)
        n.hostLines.push({ text: "⇡ " + at.publicIp, pub: true });
      n.icon = ICONS.byId[n.id] || (n.disp === "cloud" ? SPECIAL.cloud : SPECIAL.vm) || null;
      n.iconSz = 18;
      const hostW = n.hostLines.length
        ? Math.max(...n.hostLines.map(h => h.text.length * SUB_W))
        : 0;
      n.w = 10 + 18 + 7 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W, hostW) + 10;
      n.h = n.hostLines.length ? 48 + (n.hostLines.length - 1) * 11 : 38;
    } else if (n.disp === "db") {
      const r = n.attrs && n.attrs.replicas;
      const eng = engineOf(n);
      n.sub = r ? `${eng} · ×${r}` : eng;
      n.icon = DB_ICON(eng);
      n.iconSz = 18;
      n.w = 10 + 18 + 7 + Math.max(n.label.length * MONO_W, n.sub.length * SUB_W) + 10;
      n.h = 36;
    } else if (n.disp === "repo") {
      if (n.id === HUB_ID) {
        n.sub = `deploys ${HUB_DEPLOYS} apps · flux gitops`;
        n.icon = ICONS.special.hub || null;
        n.iconSz = 40;
        n.w = 14 + 40 + 11 + Math.max(n.label.length * 10, n.sub.length * SUB_W + 10) + 14;
        n.h = 78;
      } else {
        n.sub = "";
        n.icon =
          (repoOrigin(n).startsWith("forgejo") ? ICONS.special.forgejo : ICONS.special.github) ||
          null;
        n.iconSz = 16;
        n.w = 10 + 16 + 7 + n.label.length * MONO_W + 10;
        n.h = 30;
      }
    } else if (n.disp === "super") {
      n.sub = `${n.count} ${n.mixed ? "nodes" : "apps"}`;
      n.icon = ICONS.special.group || null;
      n.iconSz = 20;
      n.w = 12 + 20 + 8 + Math.max(n.label.length * 7.4, n.sub.length * SUB_W) + 34;
      n.h = 44;
    }
    if (n.docked && n.docked.length) {
      const dockW = Math.max(
        ...n.docked.map(
          dk => 8 + (dk.icon ? 20 : 0) + Math.max(dk.name.length * 5.8, dk.sub.length * 4.7) + 20
        )
      );
      n.w = Math.max(n.w, 10 + dockW + 10);
      n.dockH = n.docked.length * 30 + 4;
      n.h += n.dockH;
    }
    if (n.chips && n.chips.length) {
      const rowW = n.chips.reduce((a, c) => a + chipWidth(c), 0) + (n.chips.length - 1) * 6;
      n.w = Math.max(n.w, 10 + rowW + 10);
      n.h += 25;
    }
    return n;
  }

  /* ----------------------------- DISPLAY MODEL ----------------------------- */
  function buildDisplay() {
    const nodes = [];
    const nodeById = new Map();
    const push = n => {
      nodes.push(n);
      nodeById.set(n.id, n);
    };

    /* H2: a repo stays standalone while ANY visible consumer still needs the
     edge drawn (isn't chip-folding or mini-card-docking it). */
    const repoNeeded = r => {
      if (hostsDock(r.id)) return true; // hosts docked mini-cards
      const apps = (appsOfRepo.get(r.id) || []).filter(a => !hidden.has(a));
      const dbs = (dbsOfRepo.get(r.id) || []).filter(d => !hidden.has(d));
      if (!apps.length && !dbs.length) return !absorbRepo; // orphan repo: global toggle
      if (
        apps.some(
          a =>
            !effAbsorbRepo(a) &&
            !isDocked(a, r.id, "deployed-from") &&
            !isDocked(r.id, a, "deployed-from")
        )
      )
        return true;
      if (
        dbs.some(
          d =>
            !absorbRepo &&
            !isDocked(d, r.id, "deployed-from") &&
            !isDocked(r.id, d, "deployed-from")
        )
      )
        return true;
      return false;
    };
    REPOS.filter(r => !hidden.has(r.id) && repoNeeded(r)).forEach(r =>
      push(decorate({ ...r, disp: "repo", label: repoShortName(r), docked: dockedListOf(r.id) }))
    );

    GROUPS.forEach(g => {
      const members = groupMembers.get(g).filter(m => !hidden.has(m.id));
      if (!members.length) return;
      if (collapsed.has(g)) {
        const chips = [];
        /* H4: count only members whose effective state actually chip-folds the
         satellite — a released member's db renders standalone instead. */
        const absDbs = members.flatMap(m =>
          effAbsorbDb(m.id)
            ? (dbsOfApp.get(m.id) || []).filter(
                db => !hidden.has(db.id) && !isDocked(m.id, db.id, "owns-db")
              )
            : []
        );
        if (absDbs.length) {
          const engines = [...new Set(absDbs.map(engineOf))];
          const one = engines.length === 1; // uniform engine → named chip
          const lbl = one ? engineShort(absDbs[0]) : "db";
          chips.push({
            kind: "db",
            text: absDbs.length > 1 ? `${absDbs.length}× ${lbl}` : lbl,
            icon: one ? DB_ICON(engines[0]) : ICONS.special.db || null,
          });
        }
        const repos = [
          ...new Set(
            members
              .filter(
                m =>
                  effAbsorbRepo(m.id) &&
                  !isDocked(m.id, (repoOfApp.get(m.id) || {}).id, "deployed-from")
              )
              .map(m => repoOfApp.get(m.id))
              .filter(r => r && !hidden.has(r.id))
          ),
        ];
        repos.slice(0, 2).forEach(r => chips.push(repoChip(r)));
        if (repos.length > 2)
          chips.push({ kind: "repo", text: `+${repos.length - 2}`, icon: null });
        const nDock = members.reduce(
          (a, m) => a + (edgeDock.get(m.id) ? edgeDock.get(m.id).size : 0),
          0
        );
        if (nDock > 0) chips.push({ kind: "dock", text: `⊕ ${nDock}`, icon: null });
        push(
          decorate({
            id: "group:" + g,
            kind: "Group",
            disp: "super",
            name: g,
            label: g,
            group: g,
            count: members.length,
            members: members.map(m => m.id),
            mixed: members.some(m => m.kind !== "App"),
            chips,
          })
        );
      } else {
        members
          .slice()
          .sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id))
          .forEach(a => {
            const chips = [];
            if (effAbsorbDb(a.id))
              chips.push(
                ...(dbsOfApp.get(a.id) || [])
                  .filter(db => !hidden.has(db.id) && !isDocked(a.id, db.id, "owns-db"))
                  .map(dbChip)
              );
            if (effAbsorbRepo(a.id)) {
              const r = repoOfApp.get(a.id);
              if (r && !hidden.has(r.id) && !isDocked(a.id, r.id, "deployed-from"))
                chips.push(repoChip(r));
            }
            const gc = gitopsChip(a);
            if (gc) chips.push(gc);
            const vc = vipChip(a); // LoadBalancer VIP
            if (vc) chips.push(vc);
            if (a.kind === "Cloud") {
              const pc = cloudChip(a); // internet-reachable flag
              if (pc) chips.push(pc);
            } else if (a.kind === "VM") {
              chips.push(vmChip(a)); // Running / Stopped badge
            }
            push(
              decorate({
                ...a,
                disp: dispOf(a),
                label: a.name,
                dgroup: g,
                chips,
                docked: dockedListOf(a.id),
              })
            );
          });
      }
    });

    DBS.forEach(d => {
      if (hidden.has(d.id)) return;
      /* H3: suppressed only when EVERY visible owner consumes it (chip or dock);
       one released owner keeps the db standalone so its edge stays reachable. */
      const owners = (ownersOfDb.get(d.id) || []).filter(o => !hidden.has(o));
      const consumedBy = o =>
        effAbsorbDb(o) || isDocked(o, d.id, "owns-db") || isDocked(d.id, o, "owns-db");
      if (
        !hostsDock(d.id) &&
        (owners.length
          ? owners.every(consumedBy)
          : repoOfDb.has(d.id) && isDocked(repoOfDb.get(d.id).id, d.id, "deployed-from"))
      )
        return;
      const chips = [];
      if (absorbRepo) {
        const r = repoOfDb.get(d.id);
        if (r && !hidden.has(r.id) && !isDocked(d.id, r.id, "deployed-from"))
          chips.push(repoChip(r));
        const gc = gitopsChip(d);
        if (gc) chips.push(gc);
      }
      push(decorate({ ...d, disp: "db", label: d.name, chips, docked: dockedListOf(d.id) }));
    });

    const remap = id => {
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
      if (hidden.has(e.src) || hidden.has(e.dst)) return; // dangling after a hide
      if (edgeConsumed(e)) return; // folded into a chip / docked mini-card
      let v, w;
      if (e.kind === "deployed-from") {
        v = remap(e.dst);
        w = remap(e.src);
      } else {
        v = remap(e.src);
        w = remap(e.dst);
      }
      if (v === w) return;
      if (!nodeById.has(v) || !nodeById.has(w)) return; // endpoint absorbed off-canvas
      const key = v + "→" + w + "|" + e.kind;
      if (agg.has(key)) {
        agg.get(key).count++;
        return;
      }
      agg.set(key, { v, w, kind: e.kind, count: 1, key });
    });

    return { nodes, nodeById, edges: [...agg.values()] };
  }

  /* ------------------------------- LAYOUT ---------------------------------- */
  /* Three fixed tiers. Middle tier = blocks (expanded cluster grids + collapsed
   super-cards) masonry-packed into N columns chosen for a landscape aspect. */
  const CARD_GAP_Y = 12; // vertical gap between cards in a grid column
  const GRID_GAP_X = 26; // horizontal gap between grid columns
  const CLUSTER_PAD = 16; // inner padding of a cluster box
  const CLUSTER_HEAD = 34; // label strip height inside the box
  const BLOCK_GAP = 42; // vertical gap between stacked blocks
  const COL_GAP = 150; // gap between middle masonry columns
  const TIER_GAP = 170; // repos→apps and apps→dbs gap
  const ROWS_CAP = 6; // max card rows inside a cluster grid column

  function computeLayout(disp) {
    /* ---- middle blocks ---- */
    const blocks = [];
    GROUPS.forEach(gr => {
      if (collapsed.has(gr)) {
        const node = disp.nodeById.get("group:" + gr);
        if (!node) return; // every member hidden
        blocks.push({ type: "super", group: gr, node, w: node.w, h: node.h });
      } else {
        const members = disp.nodes.filter(n => CARD_DISP.has(n.disp) && n.dgroup === gr);
        if (!members.length) return; // every member hidden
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
      disp.nodes
        .filter(n => n.disp === "db")
        .forEach(n => blocks.push({ type: "super", group: null, node: n, w: n.w, h: n.h }));
    }

    /* ---- choose masonry column count for a ~1.8 landscape aspect ---- */
    const repoNodes = disp.nodes.filter(n => n.disp === "repo");
    const dbNodes = absorbDb ? [] : disp.nodes.filter(n => n.disp === "db");
    const repoColW = repoNodes.length ? Math.max(...repoNodes.map(n => n.w)) : 0;
    const dbColW = dbNodes.length ? Math.max(...dbNodes.map(n => n.w)) : 0;
    let best = null;
    for (let C = 1; C <= 4; C++) {
      const cols = Array.from({ length: C }, () => ({ h: 0, w: 0, blocks: [] }));
      blocks
        .slice()
        .sort((a, b) => b.h - a.h)
        .forEach(b => {
          const c = cols.reduce((m, x) => (x.h < m.h ? x : m), cols[0]);
          c.blocks.push(b);
          c.h += b.h + BLOCK_GAP;
          c.w = Math.max(c.w, b.w);
        });
      const midW = cols.reduce((a, c) => a + c.w, 0) + (C - 1) * COL_GAP;
      const height = Math.max(...cols.map(c => c.h - BLOCK_GAP));
      const width = (repoColW ? repoColW + TIER_GAP : 0) + midW + (dbColW ? TIER_GAP + dbColW : 0);
      const score = Math.abs(width / height - 1.8);
      if (!best || score < best.score) best = { C, cols, width, height, score };
    }
    const { cols, height: midH } = best;

    /* ---- place middle blocks ---- */
    const clusters = [];
    let x = repoColW ? repoColW + TIER_GAP : 0;
    cols.forEach(c => {
      let y = (midH - (c.h - BLOCK_GAP)) / 2; // center shorter columns
      c.blocks.forEach(b => {
        b.x = x;
        b.y = y; // top-left of block
        if (b.type === "super") {
          b.node.x = x + b.node.w / 2;
          b.node.y = y + b.node.h / 2;
        } else {
          b.members.forEach((m, i) => {
            const col = Math.floor(i / b.rows),
              row = i % b.rows;
            m.x = x + CLUSTER_PAD + col * (b.cardW + GRID_GAP_X) + m.w / 2;
            m.y = y + CLUSTER_HEAD + CLUSTER_PAD + row * (b.cardH + CARD_GAP_Y) + m.h / 2;
          });
          clusters.push({
            id: "cluster:" + b.group,
            group: b.group,
            count: b.count,
            x: x + b.w / 2,
            y: y + b.h / 2,
            w: b.w,
            h: b.h,
          });
        }
        y += b.h + BLOCK_GAP;
      });
      x += c.w + COL_GAP;
    });
    const dbX = x - COL_GAP + TIER_GAP;

    /* ---- side tiers: barycenter order, overlap-resolved, centered ---- */
    const targetsY = new Map(); // display node id -> y (for barycenter)
    disp.nodes.forEach(n => {
      if (n.x != null) targetsY.set(n.id, n.y);
    });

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
      items.forEach(it => {
        it.x = cx;
      });
    }

    if (repoNodes.length) placeTier(repoNodes, repoColW / 2, 18);
    if (dbNodes.length) placeTier(dbNodes, dbX + dbColW / 2, 14);

    return { clusters };
  }

  /* ------------------------------- SVG SETUP ------------------------------- */
  const svg = d3.select(byId("graph"));
  let W = root.clientWidth || 1200,
    H = root.clientHeight || 800;
  svg.attr("viewBox", [0, 0, W, H]);

  const defs = svg.append("defs");
  function glowFilter(id, blur) {
    const f = defs
      .append("filter")
      .attr("id", id)
      .attr("x", "-80%")
      .attr("y", "-80%")
      .attr("width", "260%")
      .attr("height", "260%");
    f.append("feGaussianBlur")
      .attr("in", "SourceGraphic")
      .attr("stdDeviation", blur)
      .attr("result", "b");
    const m = f.append("feMerge");
    m.append("feMergeNode").attr("in", "b");
    m.append("feMergeNode").attr("in", "SourceGraphic");
  }
  glowFilter("glow-sm", 1.6);
  glowFilter("glow-hub", 6);

  const hubGrad = defs
    .append("linearGradient")
    .attr("id", "hub-grad")
    .attr("x1", "0")
    .attr("y1", "0")
    .attr("x2", "0")
    .attr("y2", "1");
  hubGrad.append("stop").attr("offset", "0%").attr("stop-color", "#3a2d0c");
  hubGrad.append("stop").attr("offset", "100%").attr("stop-color", "#1d1605");

  Object.entries(EDGE_COLOR).forEach(([kind, color]) => {
    defs
      .append("marker")
      .attr("id", "arrow-" + kind)
      .attr("viewBox", "0 -4 8 8")
      .attr("refX", 7)
      .attr("refY", 0)
      .attr("markerWidth", 6.5)
      .attr("markerHeight", 6.5)
      .attr("orient", "auto")
      .append("path")
      .attr("d", "M0,-3.2L7,0L0,3.2")
      .attr("fill", color)
      .attr("fill-opacity", 0.85);
  });

  const viewportG = svg.append("g").attr("class", "viewport");
  const gClusters = viewportG.append("g").attr("class", "clusters");
  const gLinks = viewportG.append("g").attr("class", "links");
  const gNodes = viewportG.append("g").attr("class", "nodes");

  const zoom = d3
    .zoom()
    .scaleExtent([0.06, 4])
    .on("zoom", ev => {
      viewportG.attr("transform", ev.transform);
      closeCtx();
    });
  svg.call(zoom);

  /* ------------------------------- RENDER ---------------------------------- */
  let layoutBBox = null;
  let neighborMap = new Map();
  let firstFit = true;

  function computeBBox(nodes, clusters) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const grow = (x0, y0, x1, y1) => {
      if (x0 < minX) minX = x0;
      if (y0 < minY) minY = y0;
      if (x1 > maxX) maxX = x1;
      if (y1 > maxY) maxY = y1;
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
    const cx = v => (ok ? Math.min(Math.max(v, bb.minX - pad), bb.maxX + pad) : v);
    const cy = v => (ok ? Math.min(Math.max(v, bb.minY - pad), bb.maxY + pad) : v);
    clusters.forEach(c => {
      const m = manualGroupPos.get(c.group);
      if (!m) return;
      m.x = cx(m.x);
      m.y = cy(m.y);
      const dx = m.x - c.x,
        dy = m.y - c.y;
      c.x = m.x;
      c.y = m.y;
      disp.nodes.forEach(n => {
        if (CARD_DISP.has(n.disp) && n.dgroup === c.group) {
          n.x += dx;
          n.y += dy;
        }
      });
    });
    disp.nodes.forEach(n => {
      const m = manualPos.get(n.id);
      if (m) {
        m.x = cx(m.x);
        m.y = cy(m.y);
        n.x = m.x;
        n.y = m.y;
      }
    });
  }

  function positionClusters(sel) {
    sel
      .select("rect.cluster-box")
      .attr("x", d => d.x - d.w / 2)
      .attr("y", d => d.y - d.h / 2)
      .attr("width", d => d.w)
      .attr("height", d => d.h)
      .attr("rx", 12);
    sel
      .select("text.cluster-label")
      .attr("x", d => d.x - d.w / 2 + 16)
      .attr("y", d => d.y - d.h / 2 + 22);
    sel
      .select("text.cluster-count")
      .attr("x", d => d.x + d.w / 2 - 14)
      .attr("y", d => d.y - d.h / 2 + 22);
  }

  function edgePath(e) {
    const s = lastDisp.nodeById.get(e.v),
      t = lastDisp.nodeById.get(e.w);
    const x0 = s.x + s.w / 2 + 1,
      y0 = s.y;
    const x1 = t.x - t.w / 2 - 7,
      y1 = t.y;
    const dx = Math.max(46, (x1 - x0) * 0.42);
    return `M${x0},${y0}C${x0 + dx},${y0} ${x1 - dx},${y1} ${x1},${y1}`;
  }

  function redrawPositions() {
    gNodes.selectAll("g.node").attr("transform", d => `translate(${d.x},${d.y})`);
    positionClusters(gClusters.selectAll("g.cluster"));
    gLinks.selectAll("path.link").attr("d", edgePath);
  }

  function render({ fit = true } = {}) {
    const disp = buildDisplay();
    const { clusters } = computeLayout(disp);
    applyManual(disp, clusters);
    lastDisp = disp;
    lastClusters = clusters;
    layoutBBox = computeBBox(disp.nodes, clusters);

    /* ---- clusters ---- */
    const cl = gClusters.selectAll("g.cluster").data(clusters, d => d.id);
    cl.exit().remove();
    const clEnter = cl
      .enter()
      .append("g")
      .attr("class", "cluster")
      .on("contextmenu", onClusterContext)
      .call(clusterDrag);
    clEnter
      .append("rect")
      .attr("class", "cluster-box")
      .on("click", (ev, d) => {
        toggleGroup(d.group);
        ev.stopPropagation();
      });
    clEnter
      .append("text")
      .attr("class", "cluster-label")
      .on("click", (ev, d) => {
        toggleGroup(d.group);
        ev.stopPropagation();
      });
    clEnter.append("text").attr("class", "cluster-count");
    const clAll = clEnter.merge(cl);
    positionClusters(clAll);
    clAll.select("text.cluster-label").text(d => d.group);
    clAll
      .select("text.cluster-count")
      .attr("text-anchor", "end")
      .text(d => "× " + d.count);

    /* ---- edges (Sankey beziers: source right edge → target left edge) ---- */
    const ln = gLinks.selectAll("path.link").data(disp.edges, d => d.key);
    ln.exit().remove();
    ln.enter()
      .append("path")
      .attr("class", "link")
      .merge(ln)
      .attr("d", edgePath)
      .attr("stroke", d => EDGE_COLOR[d.kind] || "#888")
      .attr("stroke-width", d =>
        d.kind === "owns-db" ? 1.7 : d.count > 1 ? Math.min(4.5, 1 + Math.log2(d.count)) : 1
      )
      .attr("stroke-opacity", d =>
        d.kind === "owns-db" ? 0.55 : d.kind === "netpol" || d.kind === "talks-to" ? 0.6 : 0.28
      )
      .attr("stroke-dasharray", d =>
        d.kind === "netpol" ? "5 4" : d.kind === "talks-to" ? "2 5" : null
      )
      .classed("link-talks", d => d.kind === "talks-to")
      .attr("marker-end", d => `url(#arrow-${d.kind})`)
      .attr("filter", "url(#glow-sm)");

    /* ---- nodes ---- */
    const nd = gNodes.selectAll("g.node").data(disp.nodes, d => d.id);
    nd.exit().remove();
    const ndEnter = nd
      .enter()
      .append("g")
      .attr("class", d => "node node-" + d.disp + (d.id === HUB_ID ? " node-hub" : ""))
      .on("mouseover", onHover)
      .on("mousemove", moveTooltip)
      .on("mouseout", onOut)
      .on("click", (ev, d) => {
        ev.stopPropagation();
        if (d.disp === "super") {
          toggleGroup(d.group);
          return;
        }
        openDetails(d.id); // node-details right sidebar (TALOS-gsgh.19)
      })
      .on("contextmenu", onNodeContext)
      .call(nodeDrag);

    ndEnter.append("rect").attr("class", "node-box");
    ndEnter.each(function (d) {
      const g = d3.select(this);
      if (d.icon) {
        g.append("image")
          .attr("class", "node-icon")
          .attr("href", resolveIcon(d.icon))
          .attr("preserveAspectRatio", "xMidYMid meet");
      } else {
        g.append("rect").attr("class", "node-mono-box");
        g.append("text").attr("class", "node-mono-letter");
      }
    });
    ndEnter.append("text").attr("class", "node-name");
    ndEnter
      .filter(d => !!d.sub)
      .append("text")
      .attr("class", "node-sub");
    ndEnter
      .filter(d => d.disp === "super")
      .append("text")
      .attr("class", "super-badge");

    const ndAll = ndEnter.merge(nd);
    ndAll.attr("transform", d => `translate(${d.x},${d.y})`);
    ndAll
      .select("rect.node-box")
      .attr("x", d => -d.w / 2)
      .attr("y", d => -d.h / 2)
      .attr("width", d => d.w)
      .attr("height", d => d.h)
      .attr("rx", d => (d.disp === "super" ? 14 : d.id === HUB_ID ? 14 : 8))
      .attr("fill", d => (d.id === HUB_ID ? "url(#hub-grad)" : null))
      .attr("filter", d => (d.id === HUB_ID ? "url(#glow-hub)" : "url(#glow-sm)"));

    const padL = d => (d.id === HUB_ID ? 14 : d.disp === "super" ? 12 : 10);
    const gap = d => (d.id === HUB_ID ? 11 : d.disp === "super" ? 8 : 7);
    const extraHostH = d =>
      d.hostLines && d.hostLines.length > 1 ? (d.hostLines.length - 1) * 11 : 0;
    const hasHost = d => !!(d.hostLines && d.hostLines.length);
    // shift content up when a chip row docks below / extra host lines stack
    const dy = d =>
      (d.chips && d.chips.length ? -12.5 : 0) - extraHostH(d) / 2 - (d.dockH || 0) / 2;
    ndAll
      .select("image.node-icon")
      .attr("x", d => -d.w / 2 + padL(d))
      .attr("y", d => -d.iconSz / 2 + dy(d))
      .attr("width", d => d.iconSz)
      .attr("height", d => d.iconSz);
    ndAll
      .select("rect.node-mono-box")
      .attr("x", d => -d.w / 2 + padL(d))
      .attr("y", d => -d.iconSz / 2 + dy(d))
      .attr("width", d => d.iconSz)
      .attr("height", d => d.iconSz)
      .attr("rx", 4);
    ndAll
      .select("text.node-mono-letter")
      .attr("x", d => -d.w / 2 + padL(d) + d.iconSz / 2)
      .attr("y", dy)
      .attr("dy", "0.34em")
      .text(d => (d.label || "?").charAt(0).toUpperCase());

    const textX = d => -d.w / 2 + padL(d) + d.iconSz + gap(d);
    ndAll
      .select("text.node-name")
      .attr("x", textX)
      .attr("y", d => dy(d) + (hasHost(d) ? -10 : d.sub ? (d.id === HUB_ID ? -6 : -3.5) : 0))
      .attr("dy", d => (d.sub ? 0 : "0.34em"))
      .text(d => d.label);
    ndAll
      .select("text.node-sub")
      .attr("x", textX)
      .attr("y", d => dy(d) + (hasHost(d) ? 2.5 : d.id === HUB_ID ? 14 : 10.5))
      .text(d => d.sub);
    /* ingress host list — one ⤷ line per host; public (non-.talos00) tinted */
    ndAll.each(function (d) {
      const sel = d3
        .select(this)
        .selectAll("text.node-host")
        .data(d.hostLines || [], (h, i) => i + "|" + h.text);
      sel.exit().remove();
      sel
        .enter()
        .append("text")
        .merge(sel)
        .attr("class", h => "node-host" + (h.pub ? " pub" : ""))
        .attr("x", textX(d))
        .attr("y", (h, i) => dy(d) + 15 + i * 11)
        .text(h => h.text);
    });
    ndAll
      .select("text.super-badge")
      .attr("x", d => d.w / 2 - 16)
      .attr("y", dy)
      .attr("dy", "0.34em")
      .text(d => d.count);

    /* ---- satellite chips docked on cards (absorb mode) ---- */
    ndAll.each(function (d) {
      const sel = d3
        .select(this)
        .selectAll("g.chip")
        .data(d.chips || [], (c, i) => i + "|" + c.kind + "|" + c.text);
      sel.exit().remove();
      const en = sel
        .enter()
        .append("g")
        .attr("class", c => "chip chip-" + c.kind);
      en.append("rect").attr("class", "chip-box");
      en.filter(c => !!c.icon)
        .append("image")
        .attr("class", "chip-icon")
        .attr("href", c => resolveIcon(c.icon))
        .attr("preserveAspectRatio", "xMidYMid meet");
      en.append("text").attr("class", "chip-text");
      const all = en.merge(sel);
      let cx = -d.w / 2 + 10;
      const cy = d.h / 2 - 23;
      all.each(function (c) {
        const w = chipWidth(c);
        const gch = d3.select(this).attr("transform", `translate(${cx},${cy})`);
        gch
          .select("rect.chip-box")
          .attr("x", 0)
          .attr("y", 0)
          .attr("width", w)
          .attr("height", 17)
          .attr("rx", 8.5);
        gch
          .select("image.chip-icon")
          .attr("x", 6)
          .attr("y", 2.5)
          .attr("width", 12)
          .attr("height", 12);
        gch
          .select("text.chip-text")
          .attr("x", c.icon ? 21 : 7)
          .attr("y", 12)
          .text(c.text);
        cx += w + 6;
      });
    });

    /* ---- docked neighbor mini-cards (absorb-edge) ---- */
    ndAll.each(function (d) {
      const sel = d3
        .select(this)
        .selectAll("g.dock-card")
        .data(d.docked || [], dk => dk.nbrId + "|" + dk.kind);
      sel.exit().remove();
      const en = sel
        .enter()
        .append("g")
        .attr("class", dk => "dock-card dock-" + String(dk.nkind || "").toLowerCase());
      en.append("rect").attr("class", "dock-box");
      en.filter(dk => !!dk.icon)
        .append("image")
        .attr("class", "dock-icon")
        .attr("href", dk => resolveIcon(dk.icon))
        .attr("preserveAspectRatio", "xMidYMid meet");
      en.append("text").attr("class", "dock-name");
      en.append("text").attr("class", "dock-sub");
      en.append("text")
        .attr("class", "dock-x")
        .text("✕")
        .on("click", (ev, dk) => {
          ev.stopPropagation();
          releaseDock(d.id, dk.nbrId, dk.kind);
        });
      const dockH = d.dockH || 0;
      const baseY = d.h / 2 - (d.chips && d.chips.length ? 25 : 0) - dockH + 4;
      const all = en.merge(sel);
      all.attr("transform", (dk, i) => `translate(${-d.w / 2 + 10},${baseY + i * 30})`);
      all
        .select("rect.dock-box")
        .attr("x", 0)
        .attr("y", 0)
        .attr("width", d.w - 20)
        .attr("height", 26)
        .attr("rx", 6);
      all.select("image.dock-icon").attr("x", 6).attr("y", 6).attr("width", 14).attr("height", 14);
      all
        .select("text.dock-name")
        .attr("x", dk => (dk.icon ? 26 : 8))
        .attr("y", 11.5)
        .text(dk => dk.name);
      all
        .select("text.dock-sub")
        .attr("x", dk => (dk.icon ? 26 : 8))
        .attr("y", 21.5)
        .text(dk => dk.sub);
      all
        .select("text.dock-x")
        .attr("x", d.w - 20 - 13)
        .attr("y", 17);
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
    updateDetailsSelection(); // keep the selected-node ring across re-renders
    if (fit) zoomToFit(firstFit ? 0 : 600);
    firstFit = false;
  }

  /* ------------------------------ ZOOM-TO-FIT ------------------------------ */
  function zoomToFit(duration = 600) {
    if (lastDisp) layoutBBox = computeBBox(lastDisp.nodes, lastClusters || []);
    if (!layoutBBox) return;
    const { minX, minY, maxX, maxY } = layoutBBox;
    const width = maxX - minX,
      height = maxY - minY;
    if (width <= 0 || height <= 0) return;
    const clean = root.classList.contains("clean");
    const details = !clean && root.classList.contains("details-open");
    // leave room for the controls panel (+ the details rail when it is open)
    const padL = 56,
      padR = clean ? 56 : details ? 580 : 270,
      padY = 50;
    const k = Math.min((W - padL - padR) / width, (H - padY * 2) / height, 1.5);
    const tx = padL + (W - padL - padR - width * k) / 2 - minX * k;
    const ty = (H - height * k) / 2 - minY * k;
    svg
      .transition()
      .duration(duration)
      .call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
  }

  /* ------------------------------ INTERACTIONS ----------------------------- */
  function toggleGroup(gr) {
    if (collapsed.has(gr)) collapsed.delete(gr);
    else collapsed.add(gr);
    render({ fit: true });
  }

  function collapseAllGroups() {
    GROUPS.forEach(g => collapsed.add(g));
    render({ fit: true });
  }
  function expandAllGroups() {
    collapsed.clear();
    render({ fit: true });
  }
  d3.select(byId("btn-collapse")).on("click", collapseAllGroups);
  d3.select(byId("btn-expand")).on("click", expandAllGroups);
  d3.select(byId("btn-reset")).on("click", () => zoomToFit(500));
  d3.select(byId("chk-clean")).on("change", function () {
    root.classList.toggle("clean", this.checked);
  });

  /* absorb toggle drives both kinds; the split-button menus can drive one each */
  function syncAbsorbCheckbox() {
    const chk = byId("chk-absorb");
    chk.checked = absorbDb && absorbRepo;
    chk.indeterminate = absorbDb !== absorbRepo;
  }
  function setAbsorb(part) {
    if (part.db != null) {
      absorbDb = part.db;
      absorbXorDb.clear();
    }
    if (part.repo != null) {
      absorbRepo = part.repo;
      absorbXorRepo.clear();
    }
    syncAbsorbCheckbox();
    render({ fit: true });
  }
  d3.select(byId("chk-absorb")).on("change", function () {
    absorbDb = absorbRepo = this.checked;
    absorbXorDb.clear();
    absorbXorRepo.clear();
    render({ fit: true });
  });

  /* ----------------------- MANUAL DRAG + RESET LAYOUT ----------------------- */
  const nodeDrag = d3
    .drag()
    .on("start", function () {
      closeCtx();
      tooltip.classed("show", false);
      d3.select(this).raise();
    })
    .on("drag", function (ev, d) {
      d.x = ev.x;
      d.y = ev.y;
      manualPos.set(d.id, { x: d.x, y: d.y }); // dragging pins it
      d3.select(this).attr("transform", `translate(${d.x},${d.y})`);
      gLinks.selectAll("path.link").attr("d", edgePath);
    });

  const clusterDrag = d3
    .drag()
    .on("start", function () {
      closeCtx();
      tooltip.classed("show", false);
    })
    .on("drag", function (ev, d) {
      const dx = ev.x - d.x,
        dyv = ev.y - d.y;
      d.x = ev.x;
      d.y = ev.y;
      manualGroupPos.set(d.group, { x: d.x, y: d.y });
      (lastDisp ? lastDisp.nodes : []).forEach(n => {
        if (CARD_DISP.has(n.disp) && n.dgroup === d.group) {
          n.x += dx;
          n.y += dyv;
          if (manualPos.has(n.id)) manualPos.set(n.id, { x: n.x, y: n.y });
        }
      });
      redrawPositions();
    });

  function resetLayout() {
    manualPos.clear();
    manualGroupPos.clear();
    render({ fit: true });
  }
  d3.select(byId("btn-reset-layout")).on("click", resetLayout);

  function togglePin(d) {
    if (manualPos.has(d.id)) {
      manualPos.delete(d.id);
      render({ fit: false });
    } else manualPos.set(d.id, { x: d.x, y: d.y });
  }
  function toggleGroupPin(group, cluster) {
    if (manualGroupPos.has(group)) {
      manualGroupPos.delete(group);
      render({ fit: false });
    } else if (cluster) manualGroupPos.set(group, { x: cluster.x, y: cluster.y });
  }
  function setEffAbsorb(id, kind, val) {
    const xor = kind === "db" ? absorbXorDb : absorbXorRepo;
    const glob = kind === "db" ? absorbDb : absorbRepo;
    if (glob === val) xor.delete(id);
    else xor.add(id);
  }
  function absorbSatellites(id, kinds) {
    kinds.forEach(k => setEffAbsorb(id, k, true));
    render({ fit: false });
  }
  function releaseSatellites(id, kinds) {
    kinds.forEach(k => setEffAbsorb(id, k, false));
    render({ fit: false });
  }

  /* ----------------------------- EDGE TOGGLES ------------------------------ */
  const edgeOn = {
    "deployed-from": true,
    "owns-db": true,
    /* connectivity edges (TALOS-gsgh.7) DEFAULT OFF — they would
                    otherwise turn the baseline view into a hairball */
    netpol: false,
    "talks-to": false,
  };
  /* talks-to + netpol toggles are injected here rather than in index.html (which
   is owned elsewhere). They reuse the SAME data-edge checkbox contract as the
   built-in toggles, start UNCHECKED (matching edgeOn above), and are picked up
   by the shared change handler below. */
  /* connectivity toggles are declared in the template; keyframes in SystemGraph.css */
  function updateEdgeVisibility() {
    gLinks.selectAll("path.link").style("display", d => (edgeOn[d.kind] ? null : "none"));
  }
  d3.select(byId("controls"))
    .selectAll("input[data-edge]")
    .on("change", function () {
      edgeOn[this.getAttribute("data-edge")] = this.checked;
      updateEdgeVisibility();
    });
  function setEdge(kind, on) {
    edgeOn[kind] = on;
    const box = byId("controls").querySelector(`input[data-edge="${kind}"]`);
    if (box) box.checked = on;
    updateEdgeVisibility();
  }

  /* ---------------------- SPLIT-BUTTON DROPDOWN MENUS ----------------------- */
  function openDropdown(anchor, build) {
    closeCtx();
    build(ctxMenu);
    ctxMenu.hidden = false;
    const r = anchor.getBoundingClientRect();
    const mw = ctxMenu.offsetWidth;
    let x = Math.min(r.right - mw, W - mw - 8);
    if (x < 8) x = 8;
    ctxMenu.style.left = x + "px";
    ctxMenu.style.top = r.bottom + 6 + "px";
  }
  function buildCollapseMenu(menu) {
    menu.appendChild(ctxHead("node kinds"));
    menu.appendChild(ctxItem("apps → group cards", null, collapseAllGroups));
    menu.appendChild(ctxItem("databases → chips", null, () => setAbsorb({ db: true })));
    menu.appendChild(ctxItem("repos → chips", null, () => setAbsorb({ repo: true })));
    const open = GROUPS.filter(g => !collapsed.has(g)).sort();
    if (open.length) {
      menu.appendChild(ctxHead("collapse group"));
      open.forEach(g =>
        menu.appendChild(
          ctxItem(`⊟ ${escHtml(g)}`, null, () => {
            collapsed.add(g);
            render({ fit: true });
          })
        )
      );
    }
    menu.appendChild(ctxHead("edges"));
    menu.appendChild(
      ctxItem("hide deployed-from edges", null, () => setEdge("deployed-from", false))
    );
    menu.appendChild(ctxItem("hide owns-db edges", null, () => setEdge("owns-db", false)));
    menu.appendChild(ctxItem("hide netpol edges", null, () => setEdge("netpol", false)));
    menu.appendChild(ctxItem("hide talks-to edges", null, () => setEdge("talks-to", false)));
  }
  function buildExpandMenu(menu) {
    menu.appendChild(ctxHead("node kinds"));
    menu.appendChild(ctxItem("apps ← expand groups", null, expandAllGroups));
    menu.appendChild(ctxItem("databases ← unfold chips", null, () => setAbsorb({ db: false })));
    menu.appendChild(ctxItem("repos ← unfold chips", null, () => setAbsorb({ repo: false })));
    const closedGroups = GROUPS.filter(g => collapsed.has(g)).sort();
    if (closedGroups.length) {
      menu.appendChild(ctxHead("expand group"));
      closedGroups.forEach(g =>
        menu.appendChild(
          ctxItem(`⊞ ${escHtml(g)}`, null, () => {
            collapsed.delete(g);
            render({ fit: true });
          })
        )
      );
    }
    menu.appendChild(ctxHead("edges"));
    menu.appendChild(
      ctxItem("show all edges", null, () => {
        setEdge("deployed-from", true);
        setEdge("owns-db", true);
      })
    );
    menu.appendChild(
      ctxItem("only deployed-from", null, () => {
        setEdge("deployed-from", true);
        setEdge("owns-db", false);
      })
    );
    menu.appendChild(
      ctxItem("only owns-db", null, () => {
        setEdge("deployed-from", false);
        setEdge("owns-db", true);
      })
    );
    menu.appendChild(ctxItem("show netpol (declared)", null, () => setEdge("netpol", true)));
    menu.appendChild(ctxItem("show talks-to (observed)", null, () => setEdge("talks-to", true)));
  }
  d3.select(byId("btn-collapse-menu")).on("click", function (ev) {
    ev.stopPropagation();
    if (!ctxMenu.hidden) {
      closeCtx();
      return;
    }
    openDropdown(this, buildCollapseMenu);
  });
  d3.select(byId("btn-expand-menu")).on("click", function (ev) {
    ev.stopPropagation();
    if (!ctxMenu.hidden) {
      closeCtx();
      return;
    }
    openDropdown(this, buildExpandMenu);
  });

  /* ----------------------- HIDE NODES / CONTEXT MENU ------------------------ */
  const ctxMenu = byId("ctxmenu");
  const ctxSub = byId("ctxsub");

  function closeCtxSub() {
    if (!ctxSub.hidden) {
      ctxSub.hidden = true;
      ctxSub.innerHTML = "";
    }
  }
  function closeCtx() {
    closeCtxSub();
    if (!ctxMenu.hidden) {
      ctxMenu.hidden = true;
      ctxMenu.innerHTML = "";
    }
  }

  /* a ctx item that opens a flyout submenu next to itself instead of acting */
  function ctxSubItem(html, build) {
    const b = document.createElement("button");
    b.className = "ctx-item sub";
    b.innerHTML = html;
    b.addEventListener("click", ev => {
      ev.stopPropagation();
      if (!ctxSub.hidden) {
        closeCtxSub();
        return;
      }
      ctxSub.innerHTML = "";
      build(ctxSub);
      ctxSub.hidden = false;
      const r = b.getBoundingClientRect();
      const sw = ctxSub.offsetWidth,
        sh = ctxSub.offsetHeight;
      let x = r.right + 4;
      if (x + sw > W - 8) x = Math.max(8, r.left - sw - 4);
      let y = r.top;
      if (y + sh > H - 8) y = Math.max(8, H - sh - 8);
      ctxSub.style.left = x + "px";
      ctxSub.style.top = y + "px";
    });
    return b;
  }
  function ctxSubAction(html, act) {
    const b = document.createElement("button");
    b.className = "ctx-item";
    b.innerHTML = html;
    b.addEventListener("click", ev => {
      ev.stopPropagation();
      closeCtx();
      act();
    });
    return b;
  }
  /* flyout content: this node's edges, dockable / releasable per edge */
  function buildAbsorbEdgeMenu(menu, d) {
    menu.appendChild(ctxHead("absorb edge → mini-card"));
    ALL_EDGES.filter(
      e => (e.src === d.id || e.dst === d.id) && !hidden.has(e.src) && !hidden.has(e.dst)
    ).forEach(e => {
      const nbrId = e.src === d.id ? e.dst : e.src;
      const nbr = NODE_BY_ID.get(nbrId);
      const nm = escHtml(nbr.kind === "Repo" ? repoShortName(nbr) : nbr.name || nbr.id);
      if (isDocked(d.id, nbrId, e.kind)) {
        menu.appendChild(
          ctxSubAction(`✕ release <b>${nm}</b> · ${e.kind}`, () => releaseDock(d.id, nbrId, e.kind))
        );
      } else if (isDocked(nbrId, d.id, e.kind)) {
        menu.appendChild(
          ctxSubAction(`✕ undock from <b>${nm}</b> · ${e.kind}`, () =>
            releaseDock(nbrId, d.id, e.kind)
          )
        );
      } else {
        menu.appendChild(
          ctxSubAction(`⊕ <b>${nm}</b> · ${e.kind}`, () => dockEdge(d.id, nbrId, e.kind))
        );
      }
    });
  }

  function ctxItem(html, cls, act) {
    const b = document.createElement("button");
    b.className = "ctx-item" + (cls ? " " + cls : "");
    b.innerHTML = html;
    b.addEventListener("click", ev => {
      ev.stopPropagation();
      closeCtx();
      act();
    });
    return b;
  }
  const escHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  function ctxSep() {
    const d = document.createElement("div");
    d.className = "ctx-sep";
    return d;
  }
  function ctxHead(label) {
    const d = document.createElement("div");
    d.className = "ctx-head";
    d.textContent = label;
    return d;
  }
  function placeCtx(cx, cy) {
    ctxMenu.hidden = false;
    const mw = ctxMenu.offsetWidth,
      mh = ctxMenu.offsetHeight;
    let x = cx + 2,
      y = cy + 2;
    if (x + mw > W - 8) x = Math.max(8, cx - mw - 2);
    if (y + mh > H - 8) y = Math.max(8, cy - mh - 2);
    x = Math.min(Math.max(8, x), Math.max(8, W - mw - 8)); // always on-screen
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
      ctxMenu.appendChild(
        ctxItem(`expand group <b>${escHtml(d.label)}</b>`, null, () => toggleGroup(d.group))
      );
      ctxMenu.appendChild(
        ctxItem(manualPos.has(d.id) ? "unpin position" : "pin position", null, () => togglePin(d))
      );
      ctxMenu.appendChild(ctxSep());
      ctxMenu.appendChild(
        ctxItem(`isolate group <b>${escHtml(d.label)}</b>`, null, () => isolateGroup(d.group))
      );
      ctxMenu.appendChild(ctxItem("hide other groups", "danger", () => hideOtherGroups(d.group)));
      ctxMenu.appendChild(
        ctxItem(`hide group <b>${escHtml(d.label)}</b>`, "danger", () => hideIds(d.members))
      );
    } else {
      const hosts = CARD_DISP.has(d.disp) ? hostsOf(d) : [];
      if (hosts.length) {
        ctxMenu.appendChild(
          ctxItem(`open <b>${escHtml(hosts[0])}</b> ↗`, null, () =>
            window.open("http://" + hosts[0], "_blank")
          )
        );
        ctxMenu.appendChild(
          ctxItem(
            "copy host",
            null,
            () => navigator.clipboard && navigator.clipboard.writeText(hosts[0])
          )
        );
        ctxMenu.appendChild(ctxSep());
      }
      ctxMenu.appendChild(
        ctxItem(manualPos.has(d.id) ? "unpin position" : "pin position", null, () => togglePin(d))
      );
      if (CARD_DISP.has(d.disp)) {
        /* H1: target only the kind(s) actually docked / dockable */
        const hasDb = (dbsOfApp.get(d.id) || []).some(db => !hidden.has(db.id));
        const r = repoOfApp.get(d.id);
        const hasRepo = !!r && !hidden.has(r.id);
        const dockedKinds = [],
          freeKinds = [];
        if (hasDb) (effAbsorbDb(d.id) ? dockedKinds : freeKinds).push("db");
        if (hasRepo) (effAbsorbRepo(d.id) ? dockedKinds : freeKinds).push("repo");
        if (dockedKinds.length) {
          ctxMenu.appendChild(
            ctxItem(`release satellites (${dockedKinds.join(" + ")})`, null, () =>
              releaseSatellites(d.id, dockedKinds)
            )
          );
        }
        if (freeKinds.length) {
          ctxMenu.appendChild(
            ctxItem(`absorb satellites → chips (${freeKinds.join(" + ")})`, null, () =>
              absorbSatellites(d.id, freeKinds)
            )
          );
        }
      }
      const myEdges = ALL_EDGES.filter(
        e => (e.src === d.id || e.dst === d.id) && !hidden.has(e.src) && !hidden.has(e.dst)
      );
      if (myEdges.length) {
        ctxMenu.appendChild(ctxSubItem("absorb edge ▸", menu => buildAbsorbEdgeMenu(menu, d)));
      }
      ctxMenu.appendChild(ctxSep());
      ctxMenu.appendChild(ctxItem(`isolate <b>${escHtml(d.label)}</b>`, null, () => isolate(d.id)));
      ctxMenu.appendChild(
        ctxItem(`hide <b>${escHtml(d.label)}</b>`, "danger", () => hideIds([d.id]))
      );
      if (CARD_DISP.has(d.disp) && d.dgroup && d.dgroup !== "standalone") {
        ctxMenu.appendChild(
          ctxItem("hide siblings", "danger", () =>
            hideIds(
              groupMembers
                .get(d.dgroup)
                .map(m => m.id)
                .filter(id => id !== d.id)
            )
          )
        );
        ctxMenu.appendChild(
          ctxItem(`hide group <b>${escHtml(d.dgroup)}</b>`, "danger", () =>
            hideIds(groupMembers.get(d.dgroup).map(m => m.id))
          )
        );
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
    ctxMenu.appendChild(
      ctxItem(`collapse group <b>${escHtml(c.group)}</b>`, null, () => toggleGroup(c.group))
    );
    ctxMenu.appendChild(
      ctxItem(manualGroupPos.has(c.group) ? "unpin group" : "pin group position", null, () =>
        toggleGroupPin(c.group, c)
      )
    );
    ctxMenu.appendChild(ctxSep());
    ctxMenu.appendChild(
      ctxItem(`isolate group <b>${escHtml(c.group)}</b>`, null, () => isolateGroup(c.group))
    );
    ctxMenu.appendChild(ctxItem("hide other groups", "danger", () => hideOtherGroups(c.group)));
    ctxMenu.appendChild(
      ctxItem(`hide group <b>${escHtml(c.group)}</b>`, "danger", () =>
        hideIds(groupMembers.get(c.group).map(m => m.id))
      )
    );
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
    ALL_NODES.forEach(n => {
      if (!keep.has(n.id)) hidden.add(n.id);
    });
    updateHiddenUI();
    render({ fit: true });
  }
  function isolateGroup(g) {
    const keep = new Set((groupMembers.get(g) || []).map(m => m.id));
    ALL_EDGES.forEach(e => {
      if (keep.has(e.src)) keep.add(e.dst);
      if (keep.has(e.dst)) keep.add(e.src);
    });
    ALL_NODES.forEach(n => {
      if (!keep.has(n.id)) hidden.add(n.id);
    });
    updateHiddenUI();
    render({ fit: true });
  }
  function hideOtherGroups(g) {
    APPS.forEach(a => {
      if (displayGroup(a) !== g) hidden.add(a.id);
    });
    // prune satellites that lost every visible consumer
    const visApps = new Set(APPS.filter(a => !hidden.has(a.id)).map(a => a.id));
    DBS.forEach(db => {
      const owners = ownersOfDb.get(db.id) || [];
      if (owners.length && !owners.some(o => visApps.has(o))) hidden.add(db.id);
    });
    REPOS.forEach(r => {
      const used = ALL_EDGES.some(
        e => e.kind === "deployed-from" && e.dst === r.id && !hidden.has(e.src)
      );
      if (!used) hidden.add(r.id);
    });
    updateHiddenUI();
    render({ fit: true });
  }
  function unhide(id) {
    hidden.delete(id);
    updateHiddenUI();
    render({ fit: true });
  }
  function showAllHidden() {
    hidden.clear();
    updateHiddenUI();
    render({ fit: true });
  }

  const hiddenSection = byId("hidden-section");
  const hiddenCountEl = byId("hidden-count");
  const hiddenListEl = byId("hidden-list");

  function pruneStalePins() {
    /* M1: a hidden node's pin is stale — drop it so it can't resurface at a
     stale column position; a fully-hidden group loses its cluster pin too. */
    [...manualPos.keys()].forEach(id => {
      if (hidden.has(id)) manualPos.delete(id);
    });
    [...manualGroupPos.keys()].forEach(g => {
      const mem = groupMembers.get(g) || [];
      if (mem.length && mem.every(m => hidden.has(m.id))) manualGroupPos.delete(g);
    });
  }

  function updateHiddenUI() {
    pruneStalePins();
    hiddenSection.hidden = hidden.size === 0;
    hiddenCountEl.textContent = hidden.size;
    hiddenListEl.innerHTML = "";
    [...hidden]
      .map(id => NODE_BY_ID.get(id))
      .filter(Boolean)
      .sort(
        (a, b) => a.kind.localeCompare(b.kind) || repoShortName(a).localeCompare(repoShortName(b))
      )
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
  d3.select(byId("btn-show-all")).on("click", showAllHidden);

  svg.on("contextmenu", ev => {
    ev.preventDefault();
    closeCtx();
  });
  on(window, "click", closeCtx);
  on(window, "keydown", ev => {
    if (ev.key === "Escape") closeCtx();
  });

  /* --------------------------------- TOOLTIP ------------------------------- */
  const tooltip = d3.select(byId("tooltip"));
  function onHover(ev, d) {
    const color = KIND_COLOR[d.kind] || "#fff";
    const rows = [];
    rows.push(
      `<div class="tt-name"><span class="tt-kind" style="background:${color};box-shadow:0 0 8px ${color}"></span>${d.label || d.name}</div>`
    );
    rows.push(
      `<div class="tt-row"><span class="k">kind</span><span class="v">${d.kind}</span></div>`
    );
    if (APPLIKE(d.kind) && d.group)
      rows.push(
        `<div class="tt-row"><span class="k">group</span><span class="v">${d.group}</span></div>`
      );
    if (d.kind === "Repo")
      rows.push(
        `<div class="tt-row"><span class="k">source</span><span class="v">${repoOrigin(d)}</span></div>`
      );
    if (d.namespace)
      rows.push(
        `<div class="tt-row"><span class="k">namespace</span><span class="v">${d.namespace}</span></div>`
      );
    if (d.kind === "Database")
      rows.push(
        `<div class="tt-row"><span class="k">engine</span><span class="v">${engineOf(d)}</span></div>`
      );
    if (d.attrs && d.attrs.replicas)
      rows.push(
        `<div class="tt-row"><span class="k">replicas</span><span class="v">${d.attrs.replicas}</span></div>`
      );
    if (d.kind === "Cloud") {
      const at = d.attrs || {};
      if (at.instanceType)
        rows.push(
          `<div class="tt-row"><span class="k">instance</span><span class="v">${at.instanceType}</span></div>`
        );
      if (at.region)
        rows.push(
          `<div class="tt-row"><span class="k">region</span><span class="v">${at.region}</span></div>`
        );
      if (at.publicIp)
        rows.push(
          `<div class="tt-row"><span class="k">public ip</span><span class="v">${at.publicIp}</span></div>`
        );
      rows.push(
        `<div class="tt-row"><span class="k">reach</span><span class="v">${cloudPublic(d) ? "internet" : "private"}</span></div>`
      );
    }
    if (d.kind === "VM")
      rows.push(
        `<div class="tt-row"><span class="k">status</span><span class="v">${(d.attrs && d.attrs.status) || "unknown"}</span></div>`
      );
    if (d.attrs && d.attrs.vip)
      rows.push(
        `<div class="tt-row"><span class="k">lb vip</span><span class="v">${d.attrs.vip}</span></div>`
      );
    if (d.kind === "Group")
      rows.push(
        `<div class="tt-row"><span class="k">members</span><span class="v">${d.count}</span></div>`
      );
    const deg = degree.get(d.id);
    if (deg)
      rows.push(
        `<div class="tt-row"><span class="k">edges</span><span class="v">${deg}</span></div>`
      );
    if (d.description) rows.push(`<div class="tt-desc">${d.description}</div>`);
    if (d.kind === "Group")
      rows.push(`<div class="tt-desc">Collapsed group — click to expand.</div>`);
    tooltip.html(rows.join("")).classed("show", true);
    moveTooltip(ev);
    highlight(d, true);
  }
  function moveTooltip(ev) {
    const pad = 18,
      tw = tooltip.node().offsetWidth,
      th = tooltip.node().offsetHeight;
    let x = ev.clientX + pad,
      y = ev.clientY + pad;
    if (x + tw > W - 10) x = ev.clientX - tw - pad;
    if (y + th > H - 10) y = ev.clientY - th - pad;
    tooltip.style("left", x + "px").style("top", y + "px");
  }
  function onOut(ev, d) {
    tooltip.classed("show", false);
    highlight(d, false);
  }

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
      setTimeout(() => {
        if (input) {
          modalInput.focus();
          modalInput.select();
        } else modalOk.focus();
      }, 0);
    });
  }
  function settleModal(val) {
    if (!modalResolve) return;
    modalOverlay.hidden = true;
    const r = modalResolve;
    modalResolve = null;
    r(val);
  }
  modalOk.addEventListener("click", ev => {
    ev.stopPropagation();
    settleModal(modalInput.hidden ? true : modalInput.value);
  });
  modalCancel.addEventListener("click", ev => {
    ev.stopPropagation();
    settleModal(null);
  });
  modalOverlay.addEventListener("click", ev => {
    if (ev.target === modalOverlay) settleModal(null);
    ev.stopPropagation();
  });
  modalOverlay.addEventListener("keydown", ev => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      settleModal(modalInput.hidden ? true : modalInput.value);
    } else if (ev.key === "Escape") {
      ev.preventDefault();
      ev.stopPropagation();
      settleModal(null);
    }
  });
  const themedPrompt = (title, value) => openModal({ title, input: true, value, okText: "save" });
  const themedConfirm = (title, body, okText = "delete") =>
    openModal({ title, body, okText, danger: true });

  const toastsEl = byId("toasts");
  function toast(html) {
    const t = document.createElement("div");
    t.className = "toast";
    t.innerHTML = html;
    toastsEl.appendChild(t);
    setTimeout(() => t.classList.add("gone"), 2300);
    setTimeout(() => t.remove(), 2800);
  }

  /* ----------------------------- SAVED VIEWS ------------------------------- */
  const VIEWS_KEY = "catalyst-system-graph:views";
  function loadViewStore() {
    try {
      return JSON.parse(localStorage.getItem(VIEWS_KEY)) || {};
    } catch {
      return {};
    }
  }
  function saveViewStore(s) {
    localStorage.setItem(VIEWS_KEY, JSON.stringify(s));
  }

  function snapshotState() {
    const t = d3.zoomTransform(svg.node());
    return {
      edgeOn: { ...edgeOn },
      collapsed: [...collapsed],
      hidden: [...hidden],
      manualPos: [...manualPos.entries()],
      manualGroupPos: [...manualGroupPos.entries()],
      absorbDb,
      absorbRepo,
      absorbXorDb: [...absorbXorDb],
      absorbXorRepo: [...absorbXorRepo],
      edgeDock: [...edgeDock.entries()].map(([h, m]) => [h, [...m.values()]]),
      transform: { k: t.k, x: t.x, y: t.y },
    };
  }
  function applyState(s) {
    Object.keys(edgeOn).forEach(k => setEdge(k, !s.edgeOn || s.edgeOn[k] !== false));
    collapsed.clear();
    (s.collapsed || []).forEach(g => collapsed.add(g));
    hidden.clear();
    (s.hidden || []).forEach(id => hidden.add(id));
    manualPos.clear();
    (s.manualPos || []).forEach(([id, p]) => manualPos.set(id, p));
    manualGroupPos.clear();
    (s.manualGroupPos || []).forEach(([g, p]) => manualGroupPos.set(g, p));
    absorbDb = !!s.absorbDb;
    absorbRepo = !!s.absorbRepo;
    absorbXorDb.clear();
    (s.absorbXorDb || []).forEach(id => absorbXorDb.add(id));
    absorbXorRepo.clear();
    (s.absorbXorRepo || []).forEach(id => absorbXorRepo.add(id));
    edgeDock.clear();
    (s.edgeDock || []).forEach(([h, list]) => {
      const m = new Map();
      list.forEach(x => m.set(dockKeyOf(x.nbrId, x.kind), x));
      edgeDock.set(h, m);
    });
    syncAbsorbCheckbox();
    updateHiddenUI();
    render({ fit: !s.transform });
    if (s.transform) {
      svg
        .transition()
        .duration(500)
        .call(
          zoom.transform,
          d3.zoomIdentity.translate(s.transform.x, s.transform.y).scale(s.transform.k)
        );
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
      o.value = n;
      o.textContent = n;
      viewSelect.appendChild(o);
    });
    if (keep && names.includes(keep)) viewSelect.value = keep;
  }
  d3.select(byId("btn-view-save")).on("click", async () => {
    const name = await themedPrompt("save view as", viewSelect.value || "");
    if (!name || !name.trim()) return;
    const store = loadViewStore();
    const existed = name.trim() in store;
    store[name.trim()] = snapshotState();
    saveViewStore(store);
    refreshViewSelect(name.trim());
    toast(`view <b>${escHtml(name.trim())}</b> ${existed ? "updated" : "saved"}`);
  });
  d3.select(byId("btn-view-load")).on("click", () => {
    const s = loadViewStore()[viewSelect.value];
    if (s) {
      applyState(s);
      toast(`view <b>${escHtml(viewSelect.value)}</b> loaded`);
    }
  });
  viewSelect.addEventListener("change", () => {
    const s = loadViewStore()[viewSelect.value];
    if (s) applyState(s);
  });
  d3.select(byId("btn-view-del")).on("click", async () => {
    const store = loadViewStore();
    const name = viewSelect.value;
    if (!name || !(name in store)) return;
    const ok = await themedConfirm(
      "delete view",
      `delete saved view <b>${escHtml(name)}</b>? this cannot be undone.`
    );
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
    id: n.id,
    kind: n.kind,
    name: n.kind === "Repo" ? repoShortName(n) : n.name || n.id,
    fields: [n.name || "", n.id, n.group || "", ...hostsOf(n)].filter(Boolean),
  }));
  function fuzzyScore(q, s) {
    q = q.toLowerCase();
    s = String(s).toLowerCase();
    if (!q) return -Infinity;
    const idx = s.indexOf(q);
    if (idx === 0) return 100 - s.length * 0.3; // prefix match
    if (idx > 0) return 70 - idx - s.length * 0.2; // substring match
    let si = 0,
      score = 0,
      streak = 0; // subsequence match
    for (const ch of q) {
      const f = s.indexOf(ch, si);
      if (f < 0) return -Infinity;
      streak = f === si ? streak + 1 : 1;
      score += 2 + streak * 2 - (f - si) * 0.5;
      si = f + 1;
    }
    return Math.min(score, 60) - s.length * 0.1;
  }
  function searchMatches(q) {
    if (!q.trim()) return [];
    return SEARCH_POOL.map(p => ({ p, s: Math.max(...p.fields.map(f => fuzzyScore(q, f))) }))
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
      nm.className = "sr-name";
      nm.textContent = p.name;
      const sub = document.createElement("span");
      const g = (NODE_BY_ID.get(p.id) || {}).group;
      sub.className = "sr-sub";
      sub.textContent = p.kind + (g ? " · " + g : "");
      row.append(dot, nm, sub);
      row.addEventListener("mousedown", ev => {
        ev.preventDefault();
        gotoNode(p.id);
      });
      searchResults.appendChild(row);
    });
  }
  searchInput.addEventListener("input", () => {
    searchSel = 0;
    renderSearchResults(searchMatches(searchInput.value));
  });
  searchInput.addEventListener("keydown", ev => {
    const list = searchMatches(searchInput.value);
    if (ev.key === "ArrowDown") {
      ev.preventDefault();
      searchSel = Math.min(searchSel + 1, list.length - 1);
      renderSearchResults(list);
    } else if (ev.key === "ArrowUp") {
      ev.preventDefault();
      searchSel = Math.max(searchSel - 1, 0);
      renderSearchResults(list);
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      if (list[searchSel]) gotoNode(list[searchSel].id);
    } else if (ev.key === "Escape") {
      searchResults.hidden = true;
      searchInput.blur();
    }
  });
  searchInput.addEventListener("blur", () =>
    setTimeout(() => {
      searchResults.hidden = true;
    }, 150)
  );
  searchInput.addEventListener("focus", () => {
    if (searchInput.value) renderSearchResults(searchMatches(searchInput.value));
  });

  function gotoNode(id) {
    searchResults.hidden = true;
    searchInput.blur();
    const orig = NODE_BY_ID.get(id);
    if (!orig) return;
    let changed = false;
    if (hidden.has(id)) {
      hidden.delete(id);
      changed = true;
    }
    if (APPLIKE(orig.kind)) {
      const g = displayGroup(orig);
      if (collapsed.has(g)) {
        collapsed.delete(g);
        changed = true;
      }
    }
    if (changed) {
      updateHiddenUI();
      render({ fit: false });
    }
    /* resolve a display target: the node itself, or — if it is folded away as a
     chip/mini-card — the card that carries it */
    let target = lastDisp.nodeById.get(id);
    if (!target && orig.kind === "Database") {
      const o = (ownersOfDb.get(id) || []).find(x => lastDisp.nodeById.get(x));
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
    const tx = W / 2 - target.x * k,
      ty = H / 2 - target.y * k;
    svg.transition().duration(650).call(zoom.transform, d3.zoomIdentity.translate(tx, ty).scale(k));
    const tid = target.id;
    gNodes.selectAll("g.node").classed("search-hit", n => n.id === tid);
    setTimeout(() => gNodes.selectAll("g.node").classed("search-hit", false), 2600);
  }

  /* ------------------------------- SUBTITLE -------------------------------- */
  (function setSubtitle() {
    const m = GRAPH.meta || {};
    const appN = m.appCount != null ? m.appCount : APPS.length - CLOUDS.length - VMS.length;
    const dbN = m.dbCount != null ? m.dbCount : DBS.length;
    const repoN = m.repoCount != null ? m.repoCount : REPOS.length;
    const edgeN = m.edgeCount != null ? m.edgeCount : ALL_EDGES.length;
    const extra = [];
    if (CLOUDS.length) extra.push(`<b>${CLOUDS.length}</b> cloud`);
    if (VMS.length) extra.push(`<b>${VMS.length}</b> vm${VMS.length > 1 ? "s" : ""}`);
    d3.select(byId("subtitle")).html(
      `<b>${repoN}</b> repos → <b>${appN}</b> apps → <b>${dbN}</b> databases` +
        (extra.length ? " · " + extra.join(" · ") : "") +
        ` · <b>${edgeN}</b> edges · dual GitOps`
    );
  })();

  /* legend rows for the new kinds only appear when the data carries them */
  (function legendKinds() {
    const show = (id, on) => {
      const el = byId(id);
      if (el) el.hidden = !on;
    };
    show("legend-cloud", CLOUDS.length > 0);
    show("legend-vm", VMS.length > 0);
  })();

  /* ------------------------------- RESIZE ---------------------------------- */
  const _ro = new ResizeObserver(() => {
    const nw = root.clientWidth,
      nh = root.clientHeight;
    if (!nw || !nh) return;
    W = nw;
    H = nh;
    svg.attr("viewBox", [0, 0, W, H]);
    zoomToFit(300);
  });
  _ro.observe(root);
  _cleanups.push(() => _ro.disconnect());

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
    "fill",
    "fill-opacity",
    "stroke",
    "stroke-width",
    "stroke-opacity",
    "stroke-dasharray",
    "stroke-linecap",
    "stroke-linejoin",
    "opacity",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "letter-spacing",
    "text-anchor",
    "text-transform",
    "paint-order",
    "display",
    "visibility",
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
      const css = await (await fetch(link.href)).text();
      const faces =
        css.match(/\/\* latin \*\/\s*@font-face\s*\{[^}]*\}/g) ||
        css.match(/@font-face\s*\{[^}]*\}/g) ||
        [];
      const out = [];
      for (const face of faces) {
        const url = (face.match(/url\((https:[^)]+)\)/) || [])[1];
        if (!url) continue;
        try {
          const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
          let bin = "";
          for (let i = 0; i < bytes.length; i += 0x8000)
            bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          out.push(face.replace(url, "data:font/woff2;base64," + btoa(bin)));
        } catch {
          /* offline — viewer falls back to the stack's system fonts */
        }
      }
      return out.join("\n");
    })();
    return fontCssPromise;
  }

  const iconDataUris = new Map();
  function iconToDataUri(href) {
    if (!iconDataUris.has(href)) {
      iconDataUris.set(
        href,
        (async () => {
          const blob = await (await fetch(href)).blob();
          return await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = rej;
            fr.readAsDataURL(blob);
          });
        })().catch(() => null)
      );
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
    mk("stop", { offset: "0%", "stop-color": "rgb(124,92,255)", "stop-opacity": 0.1 }, r1);
    mk("stop", { offset: "100%", "stop-color": "rgb(124,92,255)", "stop-opacity": 0 }, r1);
    const r2 = mk("radialGradient", { id: "exp-glow2", cx: "82%", cy: "88%", r: "55%" }, defsEl);
    mk("stop", { offset: "0%", "stop-color": "rgb(255,43,214)", "stop-opacity": 0.07 }, r2);
    mk("stop", { offset: "100%", "stop-color": "rgb(255,43,214)", "stop-opacity": 0 }, r2);
    let ref = defsEl.nextSibling;
    ["url(#exp-bg)", "url(#exp-glow1)", "url(#exp-glow2)"].forEach(fill => {
      const r = document.createElementNS(NS, "rect");
      r.setAttribute("x", 0);
      r.setAttribute("y", 0);
      r.setAttribute("width", w);
      r.setAttribute("height", h);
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
      if (!uri) {
        img.remove();
        return;
      } // unreachable icon: drop, don't break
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

    const text =
      '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone);
    return { text, width: w, height: h };
  }

  function downloadBlob(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function exportStamp() {
    const d = new Date(),
      z = x => String(x).padStart(2, "0");
    return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
  }

  async function exportSvg() {
    try {
      const { text } = await buildExportSvg();
      downloadBlob(
        new Blob([text], { type: "image/svg+xml;charset=utf-8" }),
        `system-graph-${exportStamp()}.svg`
      );
      toast("standalone <b>SVG</b> downloaded");
    } catch (e) {
      console.error("svg export failed:", e);
      toast("svg export <b>failed</b> — see console");
    }
  }
  async function exportPng() {
    try {
      const { text, width, height } = await buildExportSvg();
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
      console.error("png export failed:", e);
      toast("png export <b>failed</b> — see console");
    }
  }
  d3.select(byId("btn-export-svg")).on("click", exportSvg);
  d3.select(byId("btn-export-png")).on("click", exportPng);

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

  const escAttr = s =>
    String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const dtRow = (k, v, cls) =>
    `<div class="dt-row"><span class="k">${escHtml(k)}</span><span class="v${cls ? " " + cls : ""}">${v}</span></div>`;
  const dtPill = (cls, text) => `<span class="dt-pill ${cls}">${escHtml(text)}</span>`;

  function dtNodeRow(nbr, sub) {
    const color = KIND_COLOR[nbr.kind] || "#888";
    const nm = nbr.kind === "Repo" ? repoShortName(nbr) : nbr.name || nbr.id;
    return (
      `<button class="dt-node-row" data-goto="${escAttr(nbr.id)}" title="${escAttr(nbr.id)}">` +
      `<span class="dot" style="background:${color};box-shadow:0 0 6px ${color}"></span>` +
      `<span class="nm">${escHtml(nm)}</span>` +
      `<span class="sub">${escHtml(sub || nbr.kind)}</span>` +
      `<span class="go">⌖</span></button>`
    );
  }

  function buildDetailsHtml(n) {
    const color = KIND_COLOR[n.kind] || "#fff";
    const at = n.attrs || {};
    const out = [];

    out.push(
      `<div class="dt-name"><span class="dt-kind-dot" style="background:${color};box-shadow:0 0 10px ${color}"></span>${escHtml(n.kind === "Repo" ? repoShortName(n) : n.name || n.id)}</div>`
    );
    out.push(`<div class="dt-id">${escHtml(n.id)}</div>`);
    if (n.description) out.push(`<p class="dt-desc">${escHtml(n.description)}</p>`);

    /* ---- own facts, by kind ---- */
    const facts = [dtRow("kind", escHtml(n.kind))];
    if (APPLIKE(n.kind)) {
      if (n.group)
        facts.push(
          dtRow(
            "group",
            escHtml(n.group) +
              (displayGroup(n) !== n.group &&
              String(displayGroup(n)).toLowerCase() !== String(n.group).toLowerCase()
                ? ` <span style="color:var(--muted)">(shown: ${escHtml(displayGroup(n))})</span>`
                : "")
          )
        );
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
      facts.push(
        dtRow("reach", cloudPublic(n) ? '<span class="pub">⇡ internet</span>' : "private")
      );
    }
    if (n.kind === "VM") {
      const st = String(at.status || "unknown");
      facts.push(dtRow("status", dtPill(/^running$/i.test(st) ? "run" : "stop", st.toLowerCase())));
      facts.push(dtRow("runtime", "kubevirt"));
    }
    if (at.vip) facts.push(dtRow("lb vip", escHtml(at.vip)));
    const deg = degree.get(n.id);
    if (deg) facts.push(dtRow("edges", String(deg)));
    out.push(`<div class="dt-section"><div class="dt-label">facts</div>${facts.join("")}</div>`);

    /* ---- ingress hosts — ALL of them, talos00 + public tinted apart ---- */
    const hosts = hostsOf(n);
    if (hosts.length) {
      out.push(
        `<div class="dt-section"><div class="dt-label">ingress hosts (${hosts.length})</div>` +
          hosts
            .map(h =>
              dtRow(
                /\.talos00$/.test(h) ? "internal" : "public",
                "⤷ " + escHtml(h),
                /\.talos00$/.test(h) ? "host" : "pub"
              )
            )
            .join("") +
          `</div>`
      );
    }

    /* ---- absorbed / related satellites, expanded ---- */
    const owned = (dbsOfApp.get(n.id) || []).filter(db => !hidden.has(db.id));
    if (owned.length) {
      out.push(
        `<div class="dt-section"><div class="dt-label">owns databases (${owned.length})</div>` +
          owned
            .map(db =>
              dtNodeRow(
                db,
                engineOf(db) + (db.attrs && db.attrs.replicas ? ` ×${db.attrs.replicas}` : "")
              )
            )
            .join("") +
          `</div>`
      );
    }
    const depRepo = APPLIKE(n.kind)
      ? repoOfApp.get(n.id)
      : n.kind === "Database"
        ? repoOfDb.get(n.id)
        : null;
    if (depRepo) {
      out.push(
        `<div class="dt-section"><div class="dt-label">deployed from</div>` +
          dtNodeRow(depRepo, repoOrigin(depRepo)) +
          `</div>`
      );
    }
    if (n.kind === "Database") {
      const owners = (ownersOfDb.get(n.id) || []).map(o => NODE_BY_ID.get(o)).filter(Boolean);
      if (owners.length) {
        out.push(
          `<div class="dt-section"><div class="dt-label">owned by (${owners.length})</div>` +
            owners.map(o => dtNodeRow(o, o.namespace || o.group || o.kind)).join("") +
            `</div>`
        );
      }
    }
    if (n.kind === "Repo") {
      const deployed = [...(appsOfRepo.get(n.id) || []), ...(dbsOfRepo.get(n.id) || [])]
        .map(id => NODE_BY_ID.get(id))
        .filter(Boolean);
      if (deployed.length) {
        out.push(
          `<div class="dt-section"><div class="dt-label">deploys (${deployed.length})</div>` +
            deployed
              .map(x =>
                dtNodeRow(
                  x,
                  x.kind === "Database" ? "db · " + engineOf(x) : x.namespace || x.group || x.kind
                )
              )
              .join("") +
            `</div>`
        );
      }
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
      const kinds = [
        "serves",
        "owns-db",
        "deployed-from",
        "depends-on",
        "talks-to",
        "netpol",
        ...byKind.keys(),
      ].filter((k, i, a) => byKind.has(k) && a.indexOf(k) === i);
      out.push(
        `<div class="dt-section"><div class="dt-label">connections</div>` +
          kinds
            .map(k => {
              const sw = EDGE_COLOR[k] || "#888";
              const rows = byKind.get(k);
              return (
                `<div class="dt-edge-head"><span class="sw" style="background:${sw};box-shadow:0 0 6px ${sw}"></span>` +
                `<span class="nm">${escHtml(k)} (${rows.length})</span></div>` +
                rows.map(r => dtNodeRow(r.nbr, r.dir + " " + r.nbr.kind.toLowerCase())).join("")
              );
            })
            .join("") +
          `</div>`
      );
    } else {
      out.push(
        `<div class="dt-section"><div class="dt-label">connections</div><div class="dt-empty">no edges</div></div>`
      );
    }
    return out.join("");
  }

  function openDetails(id) {
    const n = NODE_BY_ID.get(id);
    if (!n) return;
    selectedDetailsId = id;
    detailsBody.innerHTML = buildDetailsHtml(n);
    detailsEl.hidden = false;
    root.classList.add("details-open");
    detailsEl.scrollTop = 0;
    updateDetailsSelection();
  }
  function closeDetails() {
    if (detailsEl.hidden) return;
    detailsEl.hidden = true;
    selectedDetailsId = null;
    root.classList.remove("details-open");
    updateDetailsSelection();
  }
  /* related-node rows: navigate/focus the node and reselect it in the sidebar */
  detailsBody.addEventListener("click", ev => {
    const row = ev.target.closest("[data-goto]");
    if (!row) return;
    ev.stopPropagation();
    const id = row.getAttribute("data-goto");
    openDetails(id);
    gotoNode(id);
  });
  byId("details-close").addEventListener("click", ev => {
    ev.stopPropagation();
    closeDetails();
  });
  detailsEl.addEventListener("click", ev => ev.stopPropagation()); // keep click-away out
  /* close on Escape — capture phase so an open ctx menu wins the first press
   (the bubble-phase listener closes it); the next Escape closes the rail.
   The modal swallows its own Escape. */
  on(
    window,
    "keydown",
    ev => {
      if (ev.key !== "Escape") return;
      if (!modalOverlay.hidden || !ctxMenu.hidden || !ctxSub.hidden) return;
      if (!searchResults.hidden && document.activeElement === searchInput) return;
      closeDetails();
    },
    true
  );
  /* click-away: empty canvas / background closes it; clicks inside the details
   rail, controls, search, menus or modal keep it open (node clicks reopen). */
  on(window, "click", ev => {
    if (detailsEl.hidden) return;
    if (
      ev.target.closest(
        "#details, #controls, #search, #legend, .ctx-menu, .modal-overlay, #view-tabs"
      )
    )
      return;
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

  function setActiveView(view) {
    const docs = view === "docs";
    root.classList.toggle("docs", docs);
    docsView.hidden = !docs;
    tabGraph.classList.toggle("active", !docs);
    tabDocs.classList.toggle("active", docs);
    tabGraph.setAttribute("aria-selected", String(!docs));
    tabDocs.setAttribute("aria-selected", String(docs));
    closeCtx();
    tooltip.classed("show", false);
    if (docs && !docsRequested) {
      docsRequested = true;
      loadSchema();
    }
  }
  tabGraph.addEventListener("click", ev => {
    ev.stopPropagation();
    setActiveView("graph");
  });
  tabDocs.addEventListener("click", ev => {
    ev.stopPropagation();
    setActiveView("docs");
  });

  async function loadSchema() {
    docsContent.innerHTML = `<div class="docs-empty">loading schema…</div>`;
    try {
      let schema = options.schema;
      if (!schema) {
        if (!options.schemaUrl) throw new Error("no schema source configured");
        const r = await fetch(options.schemaUrl, { headers: { Accept: "application/json" } });
        if (!r.ok) throw new Error("HTTP " + r.status);
        schema = await r.json();
      }
      if (!schema || (!Array.isArray(schema.annotations) && !Array.isArray(schema.sources)))
        throw new Error("malformed schema payload");
      renderSchema(schema);
    } catch (e) {
      renderSchemaUnavailable(e);
    }
  }

  function renderSchemaUnavailable(err) {
    docsMeta.textContent = "how the system graph derives itself from cluster metadata";
    docsContent.innerHTML =
      `<div class="docs-empty">schema endpoint <b>not available</b><br/>` +
      `GET /api/schema — ${escHtml((err && err.message) || "offline")}<br/>` +
      `serve the demo through the system-graph server to load the live annotation contract.` +
      `<br/><button class="btn" id="docs-retry">↻ retry</button></div>`;
    const b = byId("docs-retry");
    if (b)
      b.addEventListener("click", ev => {
        ev.stopPropagation();
        loadSchema();
      });
  }

  function covHtml(c) {
    if (!c || (c.total == null && c.declared == null)) return "";
    const declared = Number(c.declared) || 0;
    const total = Number(c.total) || 0;
    const pct = total ? Math.round((declared / total) * 100) : 0;
    let html =
      `<div class="anno-cov">` +
      `<div class="cov-bar"><div class="cov-fill${pct < 50 ? " low" : ""}" style="width:${Math.min(100, pct)}%"></div></div>` +
      `<span class="cov-num"><b>${declared}</b>/${total} declared · ${pct}%</span></div>`;
    const miss = Array.isArray(c.missingExamples) ? c.missingExamples.slice(0, 6) : [];
    if (miss.length) {
      const more = Math.max(0, total - declared - miss.length);
      html +=
        `<div class="anno-missing">missing: ` +
        miss.map(m => `<span class="mx">${escHtml(m)}</span>`).join("") +
        (more > 0 ? ` +${more} more` : "") +
        `</div>`;
    }
    return html;
  }

  function renderSchema(schema) {
    const annos = Array.isArray(schema.annotations) ? schema.annotations : [];
    const sources = Array.isArray(schema.sources) ? schema.sources : [];
    const bits = [
      `${annos.length} annotation${annos.length === 1 ? "" : "s"}`,
      `${sources.length} source${sources.length === 1 ? "" : "s"}`,
    ];
    if (schema.generatedAt) bits.push("generated " + schema.generatedAt);
    docsMeta.textContent = bits.join(" · ");

    const out = [];
    out.push(`<div class="docs-section-label">annotations</div>`);
    out.push(
      `<p class="docs-section-note">the annotation contract — keys the graph reads off cluster objects, what each one drives, and live declaration coverage.</p>`
    );
    if (!annos.length) {
      out.push(`<div class="docs-empty">no annotations in the schema payload</div>`);
    } else {
      annos.forEach(a => {
        const drives = []
          .concat(a.drives || [])
          .filter(Boolean)
          .map(escHtml)
          .join(" · ");
        out.push(
          `<div class="anno-card">` +
            `<div class="anno-top"><span class="anno-key">${escHtml(a.key || "(unnamed)")}</span>` +
            (drives ? `<span class="anno-drives">drives: ${drives}</span>` : "") +
            `</div>` +
            (a.description ? `<div class="anno-desc">${escHtml(a.description)}</div>` : "") +
            covHtml(a.coverage) +
            `</div>`
        );
      });
    }

    out.push(`<div class="docs-section-label">sources</div>`);
    out.push(
      `<p class="docs-section-note">the CRDs / GVRs the graph is derived from, what each produces, and the live object count.</p>`
    );
    if (!sources.length) {
      out.push(`<div class="docs-empty">no sources in the schema payload</div>`);
    } else {
      out.push(
        `<div class="src-wrap"><table class="src-table">` +
          `<thead><tr><th>kind</th><th>gvr</th><th>produces</th><th style="text-align:right">live count</th></tr></thead><tbody>` +
          sources
            .map(
              s =>
                `<tr><td class="skind">${escHtml(s.kind || "")}</td>` +
                `<td class="gvr">${escHtml(s.gvr || "")}</td>` +
                `<td>${escHtml(
                  []
                    .concat(s.produces || [])
                    .filter(Boolean)
                    .join(" · ")
                )}</td>` +
                `<td class="cnt">${s.count != null ? escHtml(s.count) : "—"}</td></tr>`
            )
            .join("") +
          `</tbody></table></div>`
      );
    }
    docsContent.innerHTML = out.join("");
  }

  /* -------------------------------- BOOT ----------------------------------- */
  render({ fit: true });

  return {
    render,
    destroy() {
      _cleanups.forEach(fn => {
        try {
          fn();
        } catch {
          /* best-effort teardown */
        }
      });
      _cleanups.length = 0;
      root.classList.remove("sg-root", "clean", "details-open", "docs");
      root.innerHTML = "";
    },
  };
}
