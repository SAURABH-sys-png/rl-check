// Turns per-repo commit lists into everything the dashboard shows.
// Pure function: no React, no network, so it's unit-tested.
import { C } from './commit-format.js';

const MAX_LANGS = 8;
const MAX_BIGGEST = 8;

export function monthRange(first, last) {
  const out = [];
  let [y, m] = first.split('-').map(Number);
  const [ly, lm] = last.split('-').map(Number);
  while ((y < ly || (y === ly && m <= lm)) && out.length < 1200) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

export function aggregate({ repos, repoData, excluded, settings }) {
  const net = settings.countMode === 'net';
  const useAdj = settings.excludeGenerated !== false;
  const excludeAI = settings.excludeAI !== false;
  const lineOf = (c) => {
    const add = useAdj ? c[C.ADD] : c[C.RAW_ADD];
    const del = useAdj ? c[C.DEL] : c[C.RAW_DEL];
    return net ? add - del : add;
  };

  const seen = new Set();
  const months = new Map();
  const langs = new Map();
  const tools = new Map();
  const biggest = [];
  const byRepo = [];
  let yours = 0;
  let ai = 0;
  let yourCommits = 0;
  let aiCommits = 0;
  let skippedGenerated = 0;
  let reposCounted = 0;
  let firstDate = null;
  let lastDate = null;

  for (const repo of repos) {
    const name = repo.nameWithOwner;
    const d = repoData?.[name] || {};
    const isExcluded = excluded.has(name);
    const row = {
      name,
      repo,
      lines: 0,
      commits: 0,
      aiLines: 0,
      aiCommits: 0,
      status: d.status || 'queued',
      error: d.error || '',
      progress: d.progress || 0,
      excluded: isExcluded,
    };
    const list = d.commits || [];

    if (isExcluded) {
      // Still show what's being left out, without touching the totals.
      for (const c of list) {
        const l = lineOf(c);
        if (c[C.AI]) {
          row.aiLines += l;
          row.aiCommits += 1;
        }
        if (!c[C.AI] || !excludeAI) {
          row.lines += l;
          row.commits += 1;
        }
      }
      byRepo.push(row);
      continue;
    }

    for (const c of list) {
      const sha = c[C.SHA];
      if (seen.has(sha)) continue; // same commit pushed to two repos counts once
      seen.add(sha);
      const lines = lineOf(c);
      const tool = c[C.AI];
      const date = String(c[C.DATE]);
      const month = date.slice(0, 7);
      const bucket = months.get(month) || { yours: 0, ai: 0 };
      if (useAdj) skippedGenerated += c[C.RAW_ADD] - c[C.ADD];

      if (tool) {
        ai += lines;
        aiCommits += 1;
        bucket.ai += lines;
        row.aiLines += lines;
        row.aiCommits += 1;
        const t = tools.get(tool) || { name: tool, lines: 0, commits: 0 };
        t.lines += lines;
        t.commits += 1;
        tools.set(tool, t);
      } else {
        yours += lines;
        yourCommits += 1;
        bucket.yours += lines;
      }
      months.set(month, bucket);

      if (!tool || !excludeAI) {
        row.lines += lines;
        row.commits += 1;
        biggest.push({ sha, repo: name, date, lines, tool });
      }
      if (!firstDate || date < firstDate) firstDate = date;
      if (!lastDate || date > lastDate) lastDate = date;
    }

    if (row.commits > 0) {
      reposCounted += 1;
      const lang = repo.language || 'Unknown';
      langs.set(lang, (langs.get(lang) || 0) + row.lines);
    }
    byRepo.push(row);
  }

  byRepo.sort((a, b) => Number(a.excluded) - Number(b.excluded) || b.lines - a.lines || a.name.localeCompare(b.name));

  let languages = [...langs.entries()].map(([name, lines]) => ({ name, lines })).sort((a, b) => b.lines - a.lines);
  if (languages.length > MAX_LANGS) {
    const rest = languages.slice(MAX_LANGS - 1);
    languages = [...languages.slice(0, MAX_LANGS - 1), { name: `Other (${rest.length})`, lines: rest.reduce((s, l) => s + l.lines, 0) }];
  }

  const keys = [...months.keys()].sort();
  const monthSeries = keys.length
    ? monthRange(keys[0], keys[keys.length - 1]).map((m) => ({ month: m, yours: months.get(m)?.yours || 0, ai: months.get(m)?.ai || 0 }))
    : [];

  biggest.sort((a, b) => b.lines - a.lines);

  return {
    total: yours + (excludeAI ? 0 : ai),
    yours,
    ai,
    yourCommits,
    aiCommits,
    commitsCounted: yourCommits + (excludeAI ? 0 : aiCommits),
    reposCounted,
    skippedGenerated,
    firstDate,
    lastDate,
    byRepo,
    languages,
    months: monthSeries,
    tools: [...tools.values()].sort((a, b) => b.lines - a.lines),
    biggest: biggest.slice(0, MAX_BIGGEST),
  };
}
