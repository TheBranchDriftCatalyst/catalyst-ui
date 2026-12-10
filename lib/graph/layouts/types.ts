/**
 * Available graph layout algorithms
 *
 * Each layout type is optimized for different graph structures:
 * - `force`: Standard physics-based simulation, good for general graphs
 * - `structured`: Organizes nodes by type into vertical columns
 * - `community`: Detects and groups related nodes automatically
 * - `dagre`: Hierarchical layered layout (used by Mermaid.js)
 * - `elk`: Advanced Eclipse Layout Kernel with multiple algorithms
 */
export type LayoutKind =
  | "force" // D3 force simulation
  | "structured" // Column-based grouping by kind
  | "community" // Community detection + hierarchical force
  | "dagre" // Dagre layered graph (Mermaid-style)
  | "elk"; // ELK (Eclipse Layout Kernel) - Advanced hierarchical

/**
 * Viewport dimensions for layout calculations
 *
 * Used to constrain and center graph layouts within the visible area.
 */
export interface LayoutDimensions {
  /** Width of the viewport in pixels */
  width: number;
  /** Height of the viewport in pixels */
  height: number;
}

/** Mutable coordinates used by static layouts and D3 simulations. */
export interface LayoutPosition {
  x?: number;
  y?: number;
  fx?: number | null;
  fy?: number | null;
}

/** A node identified by the graph, with optional text for layout engines. */
export interface LayoutNode extends LayoutPosition {
  id: string;
  name?: string;
}

export interface LayoutEdge {
  src: string;
  dst: string;
}
