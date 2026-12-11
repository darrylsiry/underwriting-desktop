// Pure module for node:test.

/**
 * Remember an async answer for `ms`, and share one call among those asking at once, so a slow or
 * stopped service costs one wait per window and not one per render (CR-085). An answer `keep` refuses
 * (an empty list from a failed lookup) is shared while it is pending, then asked for again (CR-194).
 */
export function memoFor<T>(
  ms: number, fn: () => Promise<T>,
  { keep = () => true, now = Date.now }: { keep?: (value: T) => boolean; now?: () => number } = {},
): () => Promise<T> {
  let held: { at: number; value: Promise<T> } | null = null;
  return () => {
    if (!held || now() - held.at >= ms) {
      const mine = { at: now(), value: fn() };
      held = mine;
      mine.value.then((v) => { if (!keep(v) && held === mine) held = null; }, () => {});
    }
    return held.value;
  };
}
