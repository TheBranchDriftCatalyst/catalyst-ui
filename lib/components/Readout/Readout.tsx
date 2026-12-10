import type { ReactNode } from "react";

export interface ReadoutProps {
  label: ReactNode;
  value: ReactNode;
  status: string;
  detail: ReactNode;
}

export function Readout({ label, value, status, detail }: ReadoutProps) {
  return (
    <div className="readout">
      <span className="k">{label}</span>
      <span className={`lvl ${status} data`}>{value}</span>
      <span className="kw">{detail}</span>
    </div>
  );
}
