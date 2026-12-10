import type { ReactNode, Ref } from "react";

export interface GraphNodeCardModel {
  node: { kind: string; name: string; group: string; engine?: string };
  connections: number;
  siblings: number;
  descriptor: {
    description?: string;
    highlight?: string;
    labels?: readonly string[];
    status?: string;
    repoUrl?: string;
    href?: string;
  } | null;
}

export interface GraphNodeCardLink {
  href: string;
  className: string;
  children: ReactNode;
}

export interface GraphNodeCardProps {
  model: GraphNodeCardModel;
  /** Exposes the positioned card element to the graph renderer. */
  cardRef?: Ref<HTMLDivElement>;
  emptyMessage?: ReactNode;
  /** Supply the host application's router when detail links need one. */
  renderDetailLink?: (link: GraphNodeCardLink) => ReactNode;
}

function renderAnchor({ href, className, children }: GraphNodeCardLink) {
  return (
    <a className={className} href={href}>
      {children}
    </a>
  );
}

export function GraphNodeCard({
  model,
  cardRef,
  emptyMessage,
  renderDetailLink = renderAnchor,
}: GraphNodeCardProps) {
  const { node, connections, siblings, descriptor } = model;
  const labels = descriptor?.labels ?? [];

  return (
    <div className="nodecard" ref={cardRef} role="tooltip" aria-live="polite">
      <div className="nc-head">
        <span className={`nc-kind k-${node.kind.toLowerCase()}`}>{node.kind}</span>
        <b>{node.name}</b>
      </div>
      <div className="nc-meta">
        <span>{node.group}</span>
        <span>
          {connections} link{connections === 1 ? "" : "s"}
        </span>
        <span>{siblings} in ns</span>
        {node.engine && <span>{node.engine}</span>}
      </div>
      {descriptor ? (
        <>
          {descriptor.description && <p className="nc-desc">{descriptor.description}</p>}
          {descriptor.highlight && <p className="nc-hi">{descriptor.highlight}</p>}
          {(labels.length > 0 || descriptor.status) && (
            <div className="nc-chips">
              {labels.slice(0, 5).map((label, index) => (
                <span key={`${index}-${label}`}>{label}</span>
              ))}
              {descriptor.status && (
                <span className={`nc-status s-${descriptor.status}`}>{descriptor.status}</span>
              )}
            </div>
          )}
          {descriptor.repoUrl && (
            <a className="nc-repo" href={descriptor.repoUrl} target="_blank" rel="noreferrer">
              {descriptor.repoUrl.replace(/^https:\/\//, "").replace(/\/$/, "")}
            </a>
          )}
          {descriptor.href &&
            renderDetailLink({
              href: descriptor.href,
              className: "nc-repo",
              children: <>detail &rarr;</>,
            })}
        </>
      ) : emptyMessage == null ? null : (
        <p className="nc-none">{emptyMessage}</p>
      )}
    </div>
  );
}
