export function weightedQuotas<T extends { weight: number }>(
  entries: T[],
  total: number,
) {
  const finiteTotal = Math.max(0, Math.min(200, Math.trunc(total) || 0));
  const weights = entries.map((entry) =>
    Math.max(0, Number.isFinite(entry.weight) ? entry.weight : 0),
  );
  const sum = weights.reduce((value, weight) => value + weight, 0);
  const exact = weights.map((weight) =>
    sum > 0 ? (weight * finiteTotal) / sum : finiteTotal / entries.length,
  );
  const count = exact.map(Math.floor);
  const residual =
    finiteTotal - count.reduce((value, number) => value + number, 0);
  const ordered = exact
    .map((value, index) => ({ index, balance: value - count[index] }))
    .sort((a, b) => b.balance - a.balance || a.index - b.index);
  for (const { index } of ordered.slice(0, residual)) count[index]++;
  return entries.map((entry, index) => ({ ...entry, quantity: count[index] }));
}
