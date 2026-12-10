import type { GraphOps } from "./graphOps";
import type { CompiledStop } from "./tourModel";

export type StopOverrides = Readonly<Record<number, GraphOps | undefined>>;

// A present key with undefined clears the authored ops for that stop.
export function opsForStop(overrides: StopOverrides | undefined, stop: CompiledStop) {
  return overrides && stop.index in overrides ? overrides[stop.index] : stop.ops;
}
