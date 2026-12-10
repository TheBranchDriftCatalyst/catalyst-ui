// Keep the existing tab key so bookmarked /catalyst/forcegraph URLs still work.
export const TAB_LABEL = "System Graph";

const systemGraphUrl = import.meta.env.VITE_SYSTEM_GRAPH_URL || "https://system-graph.talos00";

export function ForceGraphTab() {
  return (
    <section aria-labelledby="system-graph-title" className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 id="system-graph-title" className="text-2xl font-semibold">
          System Graph
        </h1>
        <a
          className="text-sm text-primary underline underline-offset-4"
          href={systemGraphUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open System Graph
        </a>
      </header>
      <iframe
        className="h-[75dvh] min-h-96 w-full rounded-lg border"
        src={systemGraphUrl}
        title="Interactive System Graph"
      />
    </section>
  );
}
