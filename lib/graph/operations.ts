/** Group graph members by an axis, preserving the input's encounter order. */
export function coalesceBuckets<T>(
  nodes: Iterable<T>,
  keyOf: (node: T) => string
): Map<string, T[]> {
  const buckets = new Map<string, T[]>();
  for (const node of nodes) {
    const key = keyOf(node);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(node);
    else buckets.set(key, [node]);
  }
  return buckets;
}
