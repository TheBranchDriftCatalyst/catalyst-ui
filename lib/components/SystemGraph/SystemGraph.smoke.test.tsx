import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { buildTemplate } from "./template";
import { createSystemGraphEngine } from "./engine";
import { clusterGraphFixture } from "./fixtures/clusterGraph";
import { clusterIconsFixture } from "./fixtures/clusterIcons";

// jsdom has no ResizeObserver; the engine constructs one. Polyfill a no-op.
beforeAll(() => {
  if (typeof (globalThis as any).ResizeObserver === "undefined") {
    (globalThis as any).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

const roots: HTMLElement[] = [];
function mount() {
  const root = document.createElement("div");
  document.body.appendChild(root);
  roots.push(root);
  return root;
}
afterEach(() => {
  roots.splice(0).forEach(r => r.remove());
});

describe("SystemGraph engine (ported)", () => {
  it("mounts, lays out the fixture and draws nodes/edges/clusters scoped to the root", () => {
    const root = mount();
    buildTemplate(root);
    const engine = createSystemGraphEngine(root, {
      data: clusterGraphFixture,
      icons: clusterIconsFixture,
      iconBasePath: "/system-graph/",
    });

    expect(root.classList.contains("sg-root")).toBe(true);
    expect(root.querySelector("#graph")).not.toBeNull();

    const nodes = root.querySelectorAll("g.node");
    const links = root.querySelectorAll("path.link");
    const clusters = root.querySelectorAll("g.cluster");
    expect(nodes.length).toBeGreaterThan(20);
    expect(links.length).toBeGreaterThan(10);
    expect(clusters.length).toBeGreaterThan(0);

    // subtitle populated from meta
    expect(root.querySelector("#subtitle")?.textContent || "").toContain("repos");

    // icon hrefs are resolved against iconBasePath
    const img = Array.from(root.querySelectorAll("image.node-icon")).find(i =>
      (i.getAttribute("href") || "").includes("/system-graph/icons/")
    );
    expect(img, "at least one node icon resolved under iconBasePath").toBeTruthy();

    engine.destroy();
    expect(root.querySelector("#graph")).toBeNull();
    expect(root.innerHTML).toBe("");
  });

  it("supports two independent instances without id collisions", () => {
    const a = mount();
    const b = mount();
    buildTemplate(a);
    buildTemplate(b);
    const ea = createSystemGraphEngine(a, { data: clusterGraphFixture });
    const eb = createSystemGraphEngine(b, { data: clusterGraphFixture });

    expect(a.querySelectorAll("g.node").length).toBeGreaterThan(20);
    expect(b.querySelectorAll("g.node").length).toBeGreaterThan(20);

    // destroying one leaves the other fully intact
    ea.destroy();
    expect(a.querySelector("#graph")).toBeNull();
    expect(b.querySelector("#graph")).not.toBeNull();
    expect(b.querySelectorAll("g.node").length).toBeGreaterThan(20);
    eb.destroy();
  });

  it("saves and restores views only under the instance's storage key", async () => {
    const first = mount();
    const second = mount();
    const firstKey = "system-graph:test:first";
    const secondKey = "system-graph:test:second";
    buildTemplate(first);
    buildTemplate(second);
    const firstOptions = { data: clusterGraphFixture, storageKey: firstKey };
    let firstEngine = createSystemGraphEngine(first, firstOptions);
    const secondEngine = createSystemGraphEngine(second, {
      data: clusterGraphFixture,
      storageKey: secondKey,
    });

    try {
      first.querySelector<HTMLButtonElement>("#btn-view-save")!.click();
      first.querySelector<HTMLInputElement>("#modal-input")!.value = "First view";
      first.querySelector<HTMLButtonElement>("#modal-ok")!.click();
      await Promise.resolve();

      expect(JSON.parse(localStorage.getItem(firstKey) ?? "{}")).toHaveProperty("First view");
      expect(localStorage.getItem(secondKey)).toBeNull();

      firstEngine.destroy();
      buildTemplate(first);
      firstEngine = createSystemGraphEngine(first, firstOptions);
      expect(first.querySelector('.view-select option[value="First view"]')).not.toBeNull();
      expect(second.querySelector('.view-select option[value="First view"]')).toBeNull();
    } finally {
      firstEngine.destroy();
      secondEngine.destroy();
      localStorage.removeItem(firstKey);
      localStorage.removeItem(secondKey);
    }
  });

  it("re-renders on demand and honors color config overrides", () => {
    const root = mount();
    buildTemplate(root);
    const engine = createSystemGraphEngine(root, {
      data: clusterGraphFixture,
      config: { edgeColors: { "owns-db": "#123456" } },
    });
    const owns = Array.from(root.querySelectorAll("path.link")).find(
      p => (p.getAttribute("stroke") || "").toLowerCase() === "#123456"
    );
    expect(owns, "owns-db edge uses the overridden color").toBeTruthy();
    engine.render({ fit: false }); // should not throw
    engine.destroy();
  });

  it("renders without an icon map (mono-letter fallback)", () => {
    const root = mount();
    buildTemplate(root);
    const engine = createSystemGraphEngine(root, { data: clusterGraphFixture });
    expect(root.querySelectorAll("g.node").length).toBeGreaterThan(20);
    // nodes without an icon get a mono-letter box instead
    expect(root.querySelectorAll("text.node-mono-letter").length).toBeGreaterThan(0);
    engine.destroy();
  });
});
