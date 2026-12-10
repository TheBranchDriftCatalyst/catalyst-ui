import { useSyncExternalStore } from "react";

export interface TourState {
  stop: number;
  phase: "travel" | "hold";
  title: string | null;
}

/** Keep render notifications separate from the per-frame transport position. */
export function createTourState() {
  let state: TourState = { stop: -1, phase: "hold", title: null };
  let time = 0;
  const listeners = new Set<() => void>();
  const snapshot = () => state;

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    setTourState(next: Partial<TourState>) {
      const merged = { ...state, ...next };
      if (
        merged.stop === state.stop &&
        merged.phase === state.phase &&
        merged.title === state.title
      )
        return;
      state = merged;
      for (const listener of listeners) listener();
    },
    useTourState() {
      return useSyncExternalStore(subscribe, snapshot, snapshot);
    },
    tourStateNow: snapshot,
    setTourTime(next: number) {
      time = next;
    },
    tourTimeNow: () => time,
  };
}
