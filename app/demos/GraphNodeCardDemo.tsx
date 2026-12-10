import { GraphNodeCard } from "@/catalyst-ui/components/GraphNodeCard";

export function GraphNodeCardDemo() {
  return (
    <div
      className={`
      [&_.nodecard]:space-y-3 [&_.nodecard]:rounded-lg [&_.nodecard]:border
      [&_.nodecard]:bg-background [&_.nodecard]:p-4 [&_.nc-head]:flex
      [&_.nc-head]:flex-wrap [&_.nc-head]:items-center [&_.nc-head]:gap-2
      [&_.nc-kind]:rounded [&_.nc-kind]:bg-primary/10 [&_.nc-kind]:px-2
      [&_.nc-kind]:text-sm [&_.nc-kind]:text-primary [&_.nc-meta]:flex
      [&_.nc-meta]:flex-wrap [&_.nc-meta]:gap-3 [&_.nc-meta]:text-sm
      [&_.nc-meta]:text-muted-foreground [&_.nc-desc]:text-sm
    `}
    >
      <GraphNodeCard
        model={{
          node: { kind: "App", name: "Example app", group: "demo" },
          connections: 2,
          siblings: 1,
          descriptor: { description: "Deploys from a repository and owns a PostgreSQL database." },
        }}
      />
    </div>
  );
}
