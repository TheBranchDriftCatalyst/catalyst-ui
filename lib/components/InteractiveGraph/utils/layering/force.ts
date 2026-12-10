import type { EdgeData } from "../../types";
import type { ForceLayoutOptions as SharedForceLayoutOptions } from "../../../../graph/layouts/force";

export { applyForceLayout, ForceLayoutConfig } from "../../../../graph/layouts/force";
export type ForceLayoutOptions = SharedForceLayoutOptions<EdgeData>;
