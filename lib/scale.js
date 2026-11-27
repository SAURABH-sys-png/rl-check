// Clean, round axis ticks (0 / 2,000 / 4,000 ...). Steps are whole lines.
export function niceTicks(min, max, count = 4) {
  let lo = Math.min(min, max);
  let hi = Math.max(min, max);
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  let step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  step = Math.max(1, Math.round(step));
  const start = Math.floor(lo / step);
  const end = Math.ceil(hi / step);
  const ticks = [];
  for (let i = start; i <= end; i++) ticks.push(i * step);
  return { ticks, lo: start * step, hi: end * step, step };
}
