// SystemGraph — DOM template.
//
// Builds the engine's chrome into the component root. This is the body of the
// original standalone `index.html`, scoped to the component (no document-level
// singletons): the root carries the `sg-root` class the stylesheet is scoped
// under, and every element the engine wires to lives inside it.
//
// Differences from the original index.html:
//   * The `#app` wrapper is dropped — the root element IS the stage.
//   * The two connectivity edge toggles (netpol / talks-to) are inlined here
//     rather than injected at runtime (the original injected them because the
//     served index.html was owned elsewhere; here we own the template).
//   * The live `/api/graph` bootstrap <script> is gone — data arrives as props.

const EDGE_COLORS_FOR_SWATCH: Record<string, string> = {
  netpol: "#fb7185",
  "talks-to": "#67e8f9",
};

function dashedSwatch(kind: string): string {
  const color = EDGE_COLORS_FOR_SWATCH[kind] || "#888";
  return `background-image:repeating-linear-gradient(90deg,${color} 0 4px,transparent 4px 7px)`;
}

/** Populate `root` with the engine chrome. Clears any prior content first. */
export function buildTemplate(root: HTMLElement): void {
  root.classList.add("sg-root");
  root.innerHTML = `
    <svg id="graph" aria-label="System topology graph"></svg>

    <header id="header" class="chrome">
      <div class="title-block">
        <h1>catalyst <span class="sep">&#8759;</span> system-graph</h1>
        <p id="subtitle" class="subtitle">loading topology&#8230;</p>
        <nav id="view-tabs" class="view-tabs" role="tablist" aria-label="view switcher">
          <button id="tab-graph" class="vtab active" role="tab" aria-selected="true">graph</button>
          <button id="tab-docs" class="vtab" role="tab" aria-selected="false">docs</button>
        </nav>
      </div>
      <div class="brand-glyph" aria-hidden="true">
        <span class="dot dot-repo"></span>
        <span class="dot dot-app"></span>
        <span class="dot dot-db"></span>
      </div>
    </header>

    <div id="search" class="chrome">
      <input id="search-input" type="text" placeholder="&#8982; search nodes, hosts, groups&#8230;" autocomplete="off" spellcheck="false" aria-label="fuzzy node search" />
      <div id="search-results" role="listbox" hidden></div>
    </div>

    <aside id="controls" class="chrome panel">
      <div class="panel-section">
        <div class="panel-label">view</div>
        <div class="btn-row">
          <div class="split-btn">
            <button id="btn-collapse" class="btn btn-primary" title="collapse all groups">collapse</button>
            <button id="btn-collapse-menu" class="btn btn-primary caret" aria-label="collapse by type" title="collapse by type&#8230;">&#9662;</button>
          </div>
          <div class="split-btn">
            <button id="btn-expand" class="btn btn-primary" title="expand all groups">expand</button>
            <button id="btn-expand-menu" class="btn btn-primary caret" aria-label="expand by type" title="expand by type&#8230;">&#9662;</button>
          </div>
        </div>
        <div class="btn-row">
          <button id="btn-reset" class="btn">zoom to fit</button>
          <button id="btn-reset-layout" class="btn">reset layout</button>
        </div>
        <label class="toggle"><input type="checkbox" id="chk-absorb" /><span class="swatch sw-absorb"></span>absorb deps &#8594; chips</label>
      </div>
      <div class="panel-section">
        <div class="panel-label">views</div>
        <select id="view-select" class="view-select" aria-label="saved views"></select>
        <div class="btn-row">
          <button id="btn-view-save" class="btn" title="save current state as a named view">save</button>
          <button id="btn-view-load" class="btn" title="load the selected view">load</button>
          <button id="btn-view-del" class="btn" title="delete the selected view">del</button>
        </div>
      </div>
      <div class="panel-section" id="hidden-section" hidden>
        <div class="panel-label">hidden (<span id="hidden-count">0</span>)</div>
        <div id="hidden-list"></div>
        <button id="btn-show-all" class="btn">show all</button>
      </div>
      <div class="panel-section">
        <div class="panel-label">edge types</div>
        <label class="toggle"><input type="checkbox" data-edge="deployed-from" checked /><span class="swatch sw-deployed"></span>deployed-from</label>
        <label class="toggle"><input type="checkbox" data-edge="owns-db" checked /><span class="swatch sw-owns"></span>owns-db</label>
        <label class="toggle"><input type="checkbox" data-edge="netpol" /><span class="swatch" style="${dashedSwatch("netpol")}"></span>netpol (declared)</label>
        <label class="toggle"><input type="checkbox" data-edge="talks-to" /><span class="swatch" style="${dashedSwatch("talks-to")}"></span>talks-to (observed)</label>
      </div>
      <div class="panel-section">
        <div class="panel-label">capture</div>
        <label class="toggle screenshot"><input type="checkbox" id="chk-clean" /><span class="swatch sw-clean"></span>clean screenshot</label>
        <div class="btn-row export-row">
          <button id="btn-export-svg" class="btn" title="download a standalone SVG (theme, icons + fonts embedded)">&#10515; svg</button>
          <button id="btn-export-png" class="btn" title="download a high-res PNG (~2400px wide)">&#10515; png</button>
        </div>
      </div>
      <div class="panel-hint">click a group label to collapse &#183; right-click a node or group box for actions &#183; drag a card or group to move it (pins) &#183; &#9662; menus collapse/expand by type &#183; drag empty canvas to pan</div>
    </aside>

    <aside id="legend" class="chrome panel">
      <div class="panel-label">node kinds</div>
      <div class="legend-row"><span class="node-chip chip-repo"></span>Repo <span class="legend-note">(GitOps source)</span></div>
      <div class="legend-row"><span class="node-chip chip-app"></span>App</div>
      <div class="legend-row"><span class="node-chip chip-db"></span>Database <span class="legend-note">(by engine)</span></div>
      <div class="legend-row" id="legend-cloud" hidden><span class="node-chip chip-cloud"></span>Cloud <span class="legend-note">(AWS / Crossplane)</span></div>
      <div class="legend-row" id="legend-vm" hidden><span class="node-chip chip-vm"></span>VM <span class="legend-note">(KubeVirt)</span></div>
      <div class="legend-row"><span class="node-chip chip-group"></span>Group <span class="legend-note">(collapsed)</span></div>
      <div class="legend-row"><span class="gitops-chip gitops-flux">flux</span><span class="gitops-chip gitops-argo">argo</span><span class="legend-note">GitOps controller</span></div>
      <div class="legend-row"><span class="host-swatch host-internal"></span>&#10551; *.talos00 <span class="legend-note">&#183; </span><span class="host-swatch host-public"></span>&#10551; public</div>
      <div class="legend-flow">repos&nbsp;&#8594;&nbsp;apps&nbsp;&#8594;&nbsp;databases</div>
    </aside>

    <aside id="details" class="chrome panel" role="complementary" aria-label="node details" hidden>
      <button id="details-close" class="details-close" aria-label="close details" title="close (Esc)">&#10005;</button>
      <div id="details-body"></div>
    </aside>

    <div id="docs-view" class="docs-view" role="tabpanel" aria-labelledby="tab-docs" hidden>
      <div class="docs-inner">
        <div class="docs-head">
          <h2>annotation contract <span class="sep">&#8759;</span> graph sources</h2>
          <p id="docs-meta" class="docs-meta">how the system graph derives itself from cluster metadata</p>
        </div>
        <div id="docs-content" class="docs-content">
          <div class="docs-empty">loading schema&#8230;</div>
        </div>
      </div>
    </div>

    <div id="ctxmenu" class="ctx-menu" role="menu" hidden></div>
    <div id="ctxsub" class="ctx-menu ctx-flyout" role="menu" hidden></div>

    <div id="tooltip" class="tooltip" role="tooltip"></div>

    <div id="modal-overlay" class="modal-overlay" hidden>
      <div id="modal" class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div id="modal-title" class="modal-title"></div>
        <div id="modal-body" class="modal-body"></div>
        <input id="modal-input" type="text" class="modal-input" autocomplete="off" spellcheck="false" />
        <div class="btn-row modal-actions">
          <button id="modal-cancel" class="btn">cancel</button>
          <button id="modal-ok" class="btn btn-primary">ok</button>
        </div>
      </div>
    </div>

    <div id="toasts" class="toasts" aria-live="polite"></div>
  `;
}
