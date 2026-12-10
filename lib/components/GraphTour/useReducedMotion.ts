import { useEffect, useState } from "react";

/** One source of truth for motion preference. Subscribes, because a viewer can
 *  flip it mid-session and a canvas animation that ignores that is a genuine
 *  accessibility failure rather than a style one. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}
