import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/catalyst-ui/ui/card";
import { CodeFlipCard } from "@/catalyst-ui/components/CodeFlipCard";
import { ImportFooter } from "@/catalyst-ui/components/CodeFlipCard/ImportFooter";
import { ScrollSnapItem } from "@/catalyst-ui/effects";
import { SystemGraphDemo } from "../demos/SystemGraphDemo";
import sourceCode from "../demos/SystemGraphDemo.tsx?raw";

export const TAB_LABEL = "Graphing";

export function GraphingTab() {
  return (
    <ScrollSnapItem align="start" className="min-w-0">
      <section aria-labelledby="graphing-title" className="space-y-8">
        <header className="max-w-2xl space-y-2">
          <h1 id="graphing-title" className="text-4xl font-semibold tracking-tight">
            Graphing
          </h1>
          <p className="text-muted-foreground">
            React components for exploring connected data, from dependency maps to guided tours.
          </p>
        </header>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0">
            <CodeFlipCard sourceCode={sourceCode} fileName="SystemGraphDemo.tsx" language="tsx">
              <Card>
                <CardHeader>
                  <CardTitle>SystemGraph</CardTitle>
                  <CardDescription>A repository, an app, and its database.</CardDescription>
                </CardHeader>
                <CardContent>
                  <SystemGraphDemo />
                </CardContent>
                <ImportFooter sourceCode={sourceCode} />
              </Card>
            </CodeFlipCard>
          </div>

          <aside aria-labelledby="components-title" className="min-w-0 space-y-4">
            <h2 id="components-title" className="text-xl font-semibold">
              Components
            </h2>
            <dl className="divide-y border-y text-sm">
              <div className="space-y-1 py-3">
                <dt>
                  <code>SystemGraph</code>
                </dt>
                <dd className="text-muted-foreground">
                  Explore a layered dependency graph with filters and node details.
                </dd>
              </div>
              <div className="space-y-1 py-3">
                <dt>
                  <code>GraphTour</code>
                </dt>
                <dd className="text-muted-foreground">
                  Guide readers through an ordered sequence of graph views.
                </dd>
              </div>
              <div className="space-y-1 py-3">
                <dt>
                  <code>StaticGraph</code>
                </dt>
                <dd className="text-muted-foreground">
                  Render a single graph view with the GraphTour layout.
                </dd>
              </div>
            </dl>
          </aside>
        </div>
      </section>
    </ScrollSnapItem>
  );
}
