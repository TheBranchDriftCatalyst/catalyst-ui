/** Rank case-insensitive prefix, substring, and subsequence matches in that order. */
export function fuzzyScore(query: string, value: unknown): number {
  const q = query.toLowerCase();
  const s = String(value).toLowerCase();
  if (!q) return -Infinity;
  const idx = s.indexOf(q);
  if (idx === 0) return 100 - s.length * 0.3; // prefix match
  if (idx > 0) return 70 - idx - s.length * 0.2; // substring match
  let si = 0,
    score = 0,
    streak = 0; // subsequence match
  for (const ch of q) {
    const f = s.indexOf(ch, si);
    if (f < 0) return -Infinity;
    streak = f === si ? streak + 1 : 1;
    score += 2 + streak * 2 - (f - si) * 0.5;
    si = f + 1;
  }
  return Math.min(score, 60) - s.length * 0.1;
}
