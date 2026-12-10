import * as d3 from "d3";
import { afterEach, expect, it, vi } from "vitest";
import { runSystemGraph, type SystemGraphRuntimeHandle } from "./systemGraphRuntime";

const shell = `
  <svg id="graph"><title>Host title</title></svg>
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

afterEach(() => {
  for (const mount of mounts.splice(0)) mount.destroy();
  document.body.replaceChildren();
  localStorage.removeItem("catalyst-system-graph:panels");
  vi.unstubAllGlobals();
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
