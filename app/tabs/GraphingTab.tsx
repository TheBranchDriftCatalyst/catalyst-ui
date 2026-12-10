import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/catalyst-ui/ui/card";
import { CodeFlipCard } from "@/catalyst-ui/components/CodeFlipCard";
import { ImportFooter } from "@/catalyst-ui/components/CodeFlipCard/ImportFooter";
import { ScrollSnapItem } from "@/catalyst-ui/effects";
import { GraphNodeCardDemo } from "../demos/GraphNodeCardDemo";
import graphNodeCardSource from "../demos/GraphNodeCardDemo.tsx?raw";
import { StaticGraphDemo } from "../demos/StaticGraphDemo";
import staticGraphSource from "../demos/StaticGraphDemo.tsx?raw";

export const TAB_LABEL = "Graphing";

export function GraphingTab() {
  return (
    <ScrollSnapItem align="start" className="min-w-0">
      <section aria-labelledby="graphing-title" className="space-y-6">
        <header className="max-w-2xl space-y-2">
          <h1 id="graphing-title" className="text-4xl font-semibold tracking-tight">
            Graphing
          </h1>
          <p className="text-muted-foreground">
            Build graph views and node details with reusable React components.
          </p>
        </header>

        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <CodeFlipCard
            sourceCode={staticGraphSource}
            fileName="StaticGraphDemo.tsx"
            language="tsx"
          >
            <Card className="min-w-0 [&_footer_code]:break-all">
              <CardHeader>
                <CardTitle>StaticGraph</CardTitle>
                <CardDescription>Inspect a small dependency graph.</CardDescription>
              </CardHeader>
              <CardContent>
                <StaticGraphDemo />
              </CardContent>
              <div className="[&_code]:break-all">
                <ImportFooter
                  imports="StaticGraph, resolveView"
                  from="@thebranchdriftcatalyst/catalyst-ui/components/GraphTour"
                />
              </div>
            </Card>
          </CodeFlipCard>

          <CodeFlipCard
            sourceCode={graphNodeCardSource}
            fileName="GraphNodeCardDemo.tsx"
            language="tsx"
          >
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>GraphNodeCard</CardTitle>
                <CardDescription>Show details for a graph node.</CardDescription>
              </CardHeader>
              <CardContent>
                <GraphNodeCardDemo />
              </CardContent>
              <div className="[&_code]:break-all">
                <ImportFooter
                  imports="GraphNodeCard"
                  from="@thebranchdriftcatalyst/catalyst-ui/components/GraphNodeCard"
                />
              </div>
            </Card>
          </CodeFlipCard>
        </div>
      </section>
    </ScrollSnapItem>
  );
}
