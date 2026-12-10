export type { LayoutDimensions, LayoutKind } from "../../../graph/layouts/types";

// Re-export layout algorithms
export { applyForceLayout, type ForceLayoutOptions } from "./layering/force";
export { applyStructuredLayout, type StructuredLayoutOptions } from "./layering/structured";
export { applyCommunityLayout, type CommunityLayoutOptions } from "./layering/community";
export { applyDagreLayout, type DagreLayoutOptions } from "./layering/dagre";
export { applyELKLayout, type ELKLayoutOptions } from "./layering/elk";

// Import configs
import { ForceLayoutConfig } from "./layering/force";
import { StructuredLayoutConfig } from "./layering/structured";
import { CommunityLayoutConfig } from "./layering/community";
import { DagreLayoutConfig } from "./layering/dagre";
import { ELKLayoutConfig } from "./layering/elk";

/**
 * Layout configuration registry
 *
 * Maps layout algorithm names to their configuration objects, which include:
 * - Human-readable name and description
 * - Configurable fields with UI metadata (labels, types, ranges, defaults)
 * - Field descriptions for user guidance
 *
 * Used to dynamically generate layout control UIs.
 *
 * @example
 * ```typescript
 * const forceConfig = LayoutConfigs.force;
 * console.log(forceConfig.name); // "Force-Directed"
 * console.log(forceConfig.fields[0].label); // "Node Repulsion"
 * ```
 */
export const LayoutConfigs = {
  force: ForceLayoutConfig,
  structured: StructuredLayoutConfig,
  community: CommunityLayoutConfig,
  dagre: DagreLayoutConfig,
  elk: ELKLayoutConfig,
};
