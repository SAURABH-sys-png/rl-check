// Commits travel (and are cached) as compact arrays to keep localStorage small:
//   [sha12, committedDateISO, add, del, rawAdd, rawDel, aiTool]
// add/del have lockfiles & generated files removed; raw* are GitHub's totals.
// aiTool is '' for your own commits, or the tool name that was detected.
export const C = { SHA: 0, DATE: 1, ADD: 2, DEL: 3, RAW_ADD: 4, RAW_DEL: 5, AI: 6 };

// Bump when the record format or counting semantics change.
export const CACHE_VERSION = 1;

export function mergeCommits(base, fresh) {
  if (!base?.length) return dedupe(fresh || []);
  const map = new Map();
  for (const c of base) map.set(c[C.SHA], c);
  for (const c of fresh || []) map.set(c[C.SHA], c);
  return [...map.values()].sort((a, b) => (a[C.DATE] < b[C.DATE] ? 1 : a[C.DATE] > b[C.DATE] ? -1 : 0));
}

function dedupe(list) {
  const seen = new Set();
  return list.filter((c) => (seen.has(c[C.SHA]) ? false : (seen.add(c[C.SHA]), true)));
}

export function latestDate(commits) {
  let max = null;
  for (const c of commits || []) if (!max || c[C.DATE] > max) max = c[C.DATE];
  return max;
}
