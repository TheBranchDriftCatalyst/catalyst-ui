/**
 * HeroScene - Composed 3D scene for WelcomeTab
 *
 * Combines StarsBackground and DesktopPCModel in a single scene
 * while maintaining separation of concerns.
 */

import { DesktopPCModel } from "@/catalyst-ui/components/ThreeJS";
import { useCalculatedThemeColors } from "@/catalyst-ui/contexts/Theme";

export interface HeroSceneProps {
  /** Number of stars (default: 5000) */
  starCount?: number;
  /** Star size (default: 0.3) */
  starSize?: number;
  /** Stars sphere radius (default: 50) */
  starRadius?: number;
  /** Enable desktop model controls (default: false) */
  enableControls?: boolean;
}

/**
 * HeroScene Component
 *
 * Renders stars background and desktop PC model in a unified scene.
 * Stars use theme gradient colors and are clickable for supernova effects.
 */
export function HeroScene({ enableControls = false }: HeroSceneProps) {
  // Called for its context side effects; the value is unused here.
  useCalculatedThemeColors();

  return (
    <>
      <DesktopPCModel enableControls={enableControls} />
    </>
  );
}
