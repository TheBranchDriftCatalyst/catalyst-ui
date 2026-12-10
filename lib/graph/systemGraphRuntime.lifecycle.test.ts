import * as d3 from "d3";
import { afterEach, expect, it, vi } from "vitest";
import { runSystemGraph, type SystemGraphRuntimeHandle } from "./systemGraphRuntime";

const shell = `
  <svg id="graph" aria-labelledby="graph-title"><title id="graph-title">Host title</title></svg>
  <div id="controls">
    <div class="panel-section"><label><input type="checkbox" data-edge="owns-db" checked></label></div>
    <input id="chk-clean" type="checkbox"><input id="chk-absorb" type="checkbox">
    <div id="live-section" hidden></div>
    <div id="hidden-section" hidden><span id="hidden-count"></span><div id="hidden-list"></div></div>
    <button id="btn-view-save"></button><select id="view-select"></select>
  </div>
  <div id="ctxmenu" hidden></div><div id="ctxsub" hidden></div><div id="tooltip"></div>
  <div id="modal-overlay" hidden>
    <h2 id="modal-title"></h2><div id="modal-body"></div><input id="modal-input">
    <button id="modal-ok"></button><button id="modal-cancel"></button>
  </div>
  <div id="toasts"></div>
  <input id="search-input"><div id="search-results" hidden></div>
  <div id="details" hidden><button id="details-close"></button><div id="details-body"></div></div>
  <button id="tab-graph" class="active" aria-selected="true"></button><button id="tab-docs"></button>
  <div id="docs-view" hidden><div id="docs-meta"></div><div id="docs-content"></div></div>
  <div id="tour" hidden><span id="tour-caption"></span><span id="tour-step"></span><span id="tour-sub"></span></div>
`;

const mounts: SystemGraphRuntimeHandle[] = [];
const viewsA = "system-graph:test:views-a";
const viewsB = "system-graph:test:views-b";

afterEach(() => {
  for (const mount of mounts.splice(0)) mount.destroy();
  document.body.replaceChildren();
  localStorage.removeItem("catalyst-system-graph:panels");
  localStorage.removeItem(viewsA);
  localStorage.removeItem(viewsB);
  vi.unstubAllGlobals();
});

it("keeps two mounted graphs independent through interaction, teardown, and remount", async () => {
  const graph = {
    nodes: {
      api: { id: "api", kind: "App", name: "Example API", group: "demo", namespace: "demo" },
      db: { id: "db", kind: "Database", name: "Orders database" },
    },
    edges: [{ src: "api", dst: "db", kind: "owns-db" }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(null, { status: 404 }))
  );

  const containerA = document.createElement("section");
  const containerB = document.createElement("section");
  Object.defineProperties(containerA, {
    clientWidth: { value: 640 },
    clientHeight: { value: 480 },
  });
  Object.defineProperties(containerB, {
    clientWidth: { value: 420 },
    clientHeight: { value: 320 },
  });
  containerA.innerHTML = shell;
  containerB.innerHTML = shell;
  document.body.append(containerA, containerB);
  const first = runSystemGraph({ d3, graph, mount: containerA, storageKey: viewsA });
  mounts.push(first);
  const second = runSystemGraph({ d3, graph, mount: containerB, storageKey: viewsB });
  mounts.push(second);

  const shellElement = <T extends Element = HTMLElement>(container: HTMLElement, id: string) =>
    container.querySelector<T>(`[data-system-graph-id="${id}"]`)!;
  const netpol = (container: HTMLElement) => container.querySelector('[data-edge="netpol"]');
  const edgeToggle = (container: HTMLElement) =>
    container.querySelector<HTMLInputElement>('[data-edge="owns-db"]')!;
  const svgA = shellElement<SVGSVGElement>(containerA, "graph");
  const svgB = shellElement<SVGSVGElement>(containerB, "graph");

  for (const svg of [svgA, svgB]) {
    expect(svg.querySelectorAll(".viewport")).toHaveLength(1);
    expect(svg.querySelectorAll(".node")).toHaveLength(2);
    const link = svg.querySelector(".link")!;
    const markerId = link.getAttribute("marker-end")?.match(/^url\(#(.+)\)$/)?.[1];
    expect(markerId).toBeDefined();
    expect([...svg.querySelector("defs")!.children].map(resource => resource.id)).toContain(
      markerId
    );
    expect(svg.getAttribute("aria-labelledby")).toBe(svg.querySelector("title")!.id);
  }
  const allIds = [...document.querySelectorAll("[id]")].map(element => element.id);
  expect(new Set(allIds).size).toBe(allIds.length);

  expect(svgA).toHaveAttribute("viewBox", "0,0,640,480");
  expect(svgB).toHaveAttribute("viewBox", "0,0,420,320");
  d3.timerFlush();
  const zoomA = d3.zoomTransform(svgA).k;
  const zoomB = d3.zoomTransform(svgB).k;
  svgA.dispatchEvent(new WheelEvent("wheel", { deltaY: -160, bubbles: true, cancelable: true }));
  expect(d3.zoomTransform(svgA).k).toBeGreaterThan(zoomA);
  expect(d3.zoomTransform(svgB).k).toBe(zoomB);

  shellElement(containerA, "chk-clean").click();
  expect(containerA).toHaveClass("clean");
  expect(containerB).not.toHaveClass("clean");
  expect(document.body).not.toHaveClass("clean");
  edgeToggle(containerA).click();
  expect(edgeToggle(containerA).checked).toBe(false);
  expect(edgeToggle(containerB).checked).toBe(true);
  expect(svgA.querySelector(".link")).toHaveStyle({ display: "none" });
  expect(svgB.querySelector(".link")).not.toHaveStyle({ display: "none" });

  const search = shellElement<HTMLInputElement>(containerA, "search-input");
  search.value = "orders";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  expect(shellElement(containerA, "search-results")).toHaveTextContent("Orders database");
  expect(shellElement(containerB, "search-results")).toBeEmptyDOMElement();
  search.value = "";
  search.dispatchEvent(new Event("input", { bubbles: true }));

  for (const svg of [svgA, svgB]) {
    svg.querySelector(".node-app")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  expect(shellElement(containerA, "details")).not.toHaveAttribute("hidden");
  expect(shellElement(containerB, "details")).not.toHaveAttribute("hidden");
  const focusInA = shellElement(containerA, "tab-graph");
  focusInA.focus();
  focusInA.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(shellElement(containerA, "details")).toHaveAttribute("hidden");
  expect(shellElement(containerB, "details")).not.toHaveAttribute("hidden");

  shellElement(containerA, "btn-view-save").click();
  const modalInput = shellElement<HTMLInputElement>(containerA, "modal-input");
  modalInput.value = "Database edges hidden";
  shellElement(containerA, "modal-ok").click();
  await vi.waitFor(() => {
    expect(shellElement<HTMLSelectElement>(containerA, "view-select").value).toBe(
      "Database edges hidden"
    );
  });
  expect(shellElement(containerB, "view-select")).not.toHaveTextContent("Database edges hidden");

  first.destroy();
  expect(containerA.querySelector("#graph")).toBe(svgA);
  expect(svgA.getAttribute("aria-labelledby")).toBe("graph-title");
  expect(svgA.querySelectorAll(".viewport, defs")).toHaveLength(0);
  expect(netpol(containerA)).toBeNull();
  expect(svgB.querySelectorAll(".viewport")).toHaveLength(1);
  expect(netpol(containerB)).not.toBeNull();
  second.setEdge("owns-db", false);
  expect(edgeToggle(containerB).checked).toBe(false);

  mounts.push(runSystemGraph({ d3, graph, mount: containerA, storageKey: viewsA }));
  expect(svgA.querySelectorAll(".viewport")).toHaveLength(1);
  expect(shellElement(containerA, "view-select")).toHaveTextContent("Database edges hidden");
  expect(shellElement(containerB, "view-select")).not.toHaveTextContent("Database edges hidden");
});

it("destroys the graph during requests and remounts in the same host shell", async () => {
  document.body.innerHTML = shell;
  let finishOldStats!: (response: Response) => void;
  let finishOldSchema!: (response: Response) => void;
  const oldStats = new Promise<Response>(resolve => {
    finishOldStats = resolve;
  });
  const oldSchema = new Promise<Response>(resolve => {
    finishOldSchema = resolve;
  });
  const fetchApi = vi
    .fn()
    .mockReturnValueOnce(oldStats)
    .mockReturnValueOnce(oldSchema)
    .mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", fetchApi);

  const first = runSystemGraph({ d3 });
  mounts.push(first);
  expect(document.querySelectorAll("#graph > .viewport")).toHaveLength(1);

  const checkbox = document.querySelector<HTMLInputElement>("#chk-clean")!;
  checkbox.click();
  expect(document.body).toHaveClass("clean");

  const docsTab = document.getElementById("tab-docs")!;
  docsTab.click();
  expect(document.body).toHaveClass("docs");

  document.getElementById("btn-view-save")!.click();
  expect(document.getElementById("modal-overlay")).not.toHaveAttribute("hidden");
  expect(fetchApi).toHaveBeenCalledTimes(2);

  first.destroy();
  first.destroy();
  expect(document.body).not.toHaveClass("clean");
  expect(document.body).not.toHaveClass("docs");
  expect(checkbox.checked).toBe(false);
  expect(document.getElementById("modal-overlay")).toHaveAttribute("hidden");
  expect(document.querySelectorAll("#graph > .viewport, #graph > defs")).toHaveLength(0);
  expect(document.querySelector("#graph > title")).toHaveTextContent("Host title");
  expect(document.querySelector('[data-edge="netpol"]')).toBeNull();
  expect(fetchApi.mock.calls.every(([, init]) => init.signal.aborted)).toBe(true);

  docsTab.click();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetchApi).toHaveBeenCalledTimes(2);

  mounts.push(runSystemGraph({ d3 }));
  expect(document.querySelectorAll("#graph > .viewport")).toHaveLength(1);
  expect(document.querySelectorAll('[data-edge="netpol"]')).toHaveLength(1);
  expect(fetchApi).toHaveBeenCalledTimes(3);

  first.setEdge("owns-db", false);
  expect(document.querySelector<HTMLInputElement>('[data-edge="owns-db"]')!.checked).toBe(true);

  finishOldStats(Response.json({ nodes: {} }));
  finishOldSchema(Response.json({ annotations: [], sources: [] }));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(document.getElementById("live-section")).toHaveAttribute("hidden");
  expect(document.getElementById("docs-content")).toBeEmptyDOMElement();
});

it("uses the host's classification and abortable data transport for an embedded graph", async () => {
  const host = document.createElement("section");
  host.innerHTML = shell;
  document.body.append(host);
  const node = { id: "api", kind: "Service", name: "Example service", group: "demo" };
  const fetchData = vi.fn(async (url: URL, _init: RequestInit) =>
    url.pathname.endsWith("/schema")
      ? Response.json({ annotations: [], sources: [{ kind: "Service", gvr: "v1/services" }] })
      : new Response(null, { status: 404 })
  );
  const handle = runSystemGraph({
    d3,
    mount: host,
    graph: { nodes: { api: node }, edges: [] },
    classifyNode: input => (input.kind === "Service" ? "App" : undefined),
    apiBase: "/host-graph/",
    fetchData,
  });
  mounts.push(handle);
  expect(host.querySelector(".node-app")).toHaveTextContent("Example service");
  expect(node.kind).toBe("Service");
  host.querySelector<HTMLButtonElement>('[data-system-graph-id="tab-docs"]')!.click();
  await vi.waitFor(() => {
    expect(host.querySelector('[data-system-graph-id="docs-content"]')).toHaveTextContent(
      "v1/services"
    );
  });
  expect(fetchData.mock.calls.map(([url]) => url.pathname)).toEqual([
    "/host-graph/stats",
    "/host-graph/schema",
  ]);
  handle.destroy();
  expect(fetchData.mock.calls.every(([, init]) => init.signal?.aborted)).toBe(true);
});
