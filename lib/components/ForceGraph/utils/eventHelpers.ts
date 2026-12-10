/**
 * Event handling utilities for D3 graph interactions
 *
 * Provides safe, error-tolerant methods for controlling event behavior
 * in D3 drag/zoom interactions. Prevents common issues like event bubbling
 * interfering with pan/zoom controls.
 *
 * **Problem Solved:**
 * D3 events have a nested structure (event.sourceEvent) that can fail
 * in various ways. These utilities handle errors gracefully and provide
 * consistent behavior across different D3 event types.
 *
 * **Use Cases:**
 * - Node dragging without triggering pan
 * - Click events without triggering zoom
 * - Safe event handling in React components
 *
 * @module ForceGraph/utils/eventHelpers
 * @see {@link https://github.com/d3/d3-drag|D3 Drag Documentation}
 * @see {@link https://github.com/d3/d3-zoom|D3 Zoom Documentation}
 */
import { createLogger } from "@/catalyst-ui/utils/logger";

const log = createLogger("ForceGraph:eventHelpers");

/**
 * Safely stop propagation of a D3 drag event
 *
 * Prevents the event from bubbling up to parent elements, which could
 * trigger unwanted behaviors like zooming when dragging a node.
 *
 * **Why It's Safe:**
 * - Handles undefined/null events gracefully
 * - Handles missing sourceEvent property
 * - Logs errors only in development
 * - Never throws exceptions
 *
 * **Common Use:**
 * ```typescript
 * const dragBehavior = d3.drag()
 *   .on('drag', (event) => {
 *     safeStopPropagation(event);  // Prevent zoom from triggering
 *     // ... update node position
 *   });
 * ```
 *
 * **Performance:**
 * - Negligible overhead
 * - Try-catch only triggers on actual errors
 * - Development logging doesn't affect production
 *
 * @param event - D3 drag event or any event with sourceEvent property
 *
 * @example
 * ```typescript
 * // In node drag handler
 * function onNodeDrag(event: any, node: NodeData) {
 *   safeStopPropagation(event);  // Prevent pan/zoom
 *   node.x = event.x;
 *   node.y = event.y;
 * }
 * ```
 */
export const safeStopPropagation = (event: any): void => {
  try {
    event?.sourceEvent?.stopPropagation();
  } catch (err) {
    // Silently fail - event propagation is a best-effort operation
    if (process.env.NODE_ENV === "development") {
      log.warn("Failed to stop event propagation", err);
    }
  }
};
