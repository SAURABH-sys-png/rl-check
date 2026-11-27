const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

export const fmt = (n) => Math.round(Number(n) || 0).toLocaleString();
export const fmtCompact = (n) => (Math.abs(n) < 10000 ? fmt(n) : compact.format(Math.round(n)));
export const fmtShort = (n) => compact.format(Math.round(n));

export function fmtMonth(ym, short = false) {
  const [y, m] = String(ym).split('-');
  const name = MONTHS[Number(m) - 1] || '';
  return short ? `${name} ’${y.slice(2)}` : `${name} ${y}`;
}

export function fmtDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function fmtPct(share) {
  const p = share * 100;
  if (p > 0 && p < 1) return '<1%';
  return `${Math.round(p)}%`;
}

export function minutesUntil(iso) {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.ceil((t - Date.now()) / 60000));
}

export const plural = (n, word, many = `${word}s`) => `${fmt(n)} ${n === 1 ? word : many}`;

// 'YYYY-MM-DD' (a local calendar day) → '27 Nov 2026', or '27 Nov' when short.
export function fmtDay(key, short = false) {
  const [y, m, d] = String(key).split('-').map(Number);
  if (!y || !m || !d) return '';
  const date = new Date(y, m - 1, d);
  const base = `${d} ${MONTHS[m - 1]}`;
  return short ? base : `${DAYS[date.getDay()]} ${base} ${y}`;
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
