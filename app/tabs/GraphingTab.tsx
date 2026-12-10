import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/catalyst-ui/ui/card";
import { CodeFlipCard } from "@/catalyst-ui/components/CodeFlipCard";
import { ScrollSnapItem } from "@/catalyst-ui/effects";
import {
  ConsequencesDemo,
  GraphCanvasDemo,
  GraphNodeCardDemo,
  ReadoutDemo,
  SectionHeadDemo,
  OpsEditorDemo,
  StopOverviewDemo,
} from "../demos/GraphingPrimitives";
import primitivesSource from "../demos/GraphingPrimitives.tsx?raw";
import { StaticGraphDemo } from "../demos/StaticGraphDemo";
import staticGraphSource from "../demos/StaticGraphDemo.tsx?raw";
import { GraphingCompositionDemo } from "../demos/GraphingCompositionDemo";
import compositionSource from "../demos/GraphingCompositionDemo.tsx?raw";
import { GraphTourDemo } from "../demos/GraphTourDemo";
import graphTourSource from "../demos/GraphTourDemo.tsx?raw";
import "./graphing.css";

export const TAB_LABEL = "Graphing";

const examples = [
  {
    name: "GraphCanvas",
    group: "Rendering",
    demo: "GraphCanvasDemo",
    description: "Draw nodes and edges from a frame and report pointer hits.",
    Component: GraphCanvasDemo,
  },
  {
    name: "StaticGraph",
    group: "Rendering",
    demo: "StaticGraphDemo",
    description: "Lay out a resolved graph as a standalone view.",
    Component: StaticGraphDemo,
  },
  {
    name: "GraphNodeCard",
    group: "Inspection and controls",
    demo: "GraphNodeCardDemo",
    description: "Inspect the metadata for a selected node.",
    Component: GraphNodeCardDemo,
  },
  {
    name: "OpsEditor",
    group: "Inspection and controls",
    demo: "OpsEditorDemo",
    description: "Change the graph rules for a tour stop.",
    Component: OpsEditorDemo,
  },
  {
    name: "Consequences",
    group: "Inspection and controls",
    demo: "ConsequencesDemo",
    description: "See which nodes and edges the rules keep, fold, or hide.",
    Component: ConsequencesDemo,
  },
  {
    name: "StopOverview",
    group: "Inspection and controls",
    demo: "StopOverviewDemo",
    description: "Compare tour stops and select one from the overview.",
    Component: StopOverviewDemo,
  },
  {
    name: "GraphTour",
    group: "Rendering",
    demo: "GraphTourDemo",
    description: "Move through an authored sequence of camera stops.",
    Component: GraphTourDemo,
  },
  {
    name: "SectionHead",
    group: "Presentation",
    demo: "SectionHeadDemo",
    description: "Label an ordered section of a graph story.",
    Component: SectionHeadDemo,
  },
  {
    name: "Readout",
    group: "Presentation",
    demo: "ReadoutDemo",
    description: "Show a graph metric and its context.",
    Component: ReadoutDemo,
  },
];

const groups = ["Rendering", "Inspection and controls", "Presentation"];

export function GraphingTab() {
  return (
    <ScrollSnapItem align="start" className="min-w-0">
      <section aria-labelledby="graphing-title" className="space-y-8">
        <header className="space-y-4 rounded-xl border bg-card/60 p-5 sm:p-8">
          <h1 id="graphing-title" className="text-4xl font-semibold tracking-tight">
            Graphing
          </h1>
          <p className="max-w-2xl text-muted-foreground">
            Explore the components on their own, then follow an order from deployment to storage in
            a composed graph tour.
          </p>
          <nav aria-label="Graphing examples" className="flex flex-wrap gap-4 text-sm">
            <a className="text-primary underline underline-offset-4" href="#graphing-gallery">
              Component gallery
            </a>
            <a className="text-primary underline underline-offset-4" href="#graphing-composition">
              Composed example
            </a>
          </nav>
        </header>

        <section aria-labelledby="graphing-gallery" className="space-y-4">
          <h2 id="graphing-gallery" className="text-2xl font-semibold">
            Component gallery
          </h2>
          {groups.map(group => (
            <section key={group} className="space-y-3 border-t pt-4">
              <h3 className="text-lg font-semibold">{group}</h3>
              <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
                {examples
                  .filter(example => example.group === group)
                  .map(({ name, description, Component, demo }) => (
                    <CodeFlipCard
                      key={name}
                      sourceCode={
                        Component === StaticGraphDemo
                          ? staticGraphSource
                          : Component === GraphTourDemo
                            ? graphTourSource
                            : primitivesSource
                      }
                      extractFunction={
                        Component === StaticGraphDemo || Component === GraphTourDemo
                          ? undefined
                          : demo
                      }
                      fileName={`${demo}.tsx`}
                      language="tsx"
                    >
                      <Card className="min-w-0">
                        <CardHeader>
                          <CardTitle>{name}</CardTitle>
                          <CardDescription>{description}</CardDescription>
                        </CardHeader>
                        <CardContent>
                          <Component />
                        </CardContent>
                      </Card>
                    </CodeFlipCard>
                  ))}
              </div>
            </section>
          ))}
        </section>

        <section aria-labelledby="graphing-composition" className="space-y-4">
          <h2 id="graphing-composition" className="text-2xl font-semibold">
            Composed example
          </h2>
          <CodeFlipCard
            sourceCode={compositionSource}
            fileName="GraphingCompositionDemo.tsx"
            language="tsx"
          >
            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>Order processing tour</CardTitle>
                <CardDescription>
                  Step through the topology, inspect a node, and change a rule to see what the graph
                  draws.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <GraphingCompositionDemo />
              </CardContent>
            </Card>
          </CodeFlipCard>
        </section>
      </section>
    </ScrollSnapItem>
  );
}
