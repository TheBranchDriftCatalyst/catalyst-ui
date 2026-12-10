import type { ReactNode } from "react";

export interface SectionHeadProps {
  n: string;
  children: ReactNode;
}

/** A heading for an ordered section. */
export function SectionHead({ n, children }: SectionHeadProps) {
  return (
    <div className="sec-head reticle">
      <span className="n data">{n}</span>
      <h2>{children}</h2>
      <span className="fill" />
    </div>
  );
}
