# System Graph runtime mounts

Use the `@thebranchdriftcatalyst/catalyst-ui/graph/runtime` entry to mount the
current System Graph renderer. The classic application calls
`runSystemGraph({ d3, graph, icons })` after its document shell and graph data
load. Its relative API endpoints, URL deep links, and default saved views
continue to work.

For embedding, put a copy of the System Graph shell inside a positioned
container with a measurable width and height. Pass that container as `mount`.
The runtime qualifies the shell's IDs and its SVG resources, scopes controls and
keyboard events to the container, and observes that container for resizes.
Style shell elements by class or their `data-system-graph-id` attribute, and
scope the mode classes such as `clean` and `details-open` to the container.

```ts
import { runSystemGraph } from "@thebranchdriftcatalyst/catalyst-ui/graph/runtime";

const handle = runSystemGraph({
  d3,
  mount: container,
  graph,
  storageKey: "example-dependency-graph",
});

// Call during host teardown, before replacing the shell.
handle.destroy();
```

Use a distinct `storageKey` for each persisted graph. Omitting it gives an
embedded graph an in-memory view store. Embedded graphs leave the host URL
alone. Set `apiBase` to enable schema, health, and log data, or supply
`fetchData` to route those requests through the host's transport. That transport
receives an abort signal scoped to the mount. Use `classifyNode` to translate
host resource kinds to the topology renderer's supported kinds.

The `SystemGraph` React component still uses its existing embeddable engine.
The source graphing demos use the separate canvas and tour components.
