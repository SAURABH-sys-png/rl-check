// Turns per-repo commit lists into everything the dashboard shows.
// Pure function: no React, no network, so it's unit-tested.
import { C } from './commit-format.js';

const MAX_LANGS = 8;
const MAX_BIGGEST = 8;
const MAX_DAYS = 365;

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Calendar day in the viewer's local timezone, so late-night commits land on the right day.
export function localDay(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : keyOf(d);
}

// The `count` local days ending on `end` (a Date), oldest first.
export function dayRange(end, count) {
  const d = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(keyOf(d));
    d.setDate(d.getDate() - 1);
  }
  return out.reverse();
}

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

export function aggregate({ repos, repoData, excluded, settings, now = new Date() }) {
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
  const days = new Map();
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
      const dayKey = localDay(date);
      const dayBucket = days.get(dayKey) || { yours: 0, ai: 0, commits: 0 };
      if (useAdj) skippedGenerated += c[C.RAW_ADD] - c[C.ADD];

      if (tool) {
        ai += lines;
        aiCommits += 1;
        bucket.ai += lines;
        dayBucket.ai += lines;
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
        dayBucket.yours += lines;
      }
      months.set(month, bucket);
      if (!tool || !excludeAI) dayBucket.commits += 1;
      days.set(dayKey, dayBucket);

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

  // Daily view: the same counting rules as the total, per local calendar day.
  const counted = (b) => (b ? b.yours + (excludeAI ? 0 : b.ai) : 0);
  const active = (k) => (days.get(k)?.commits || 0) > 0;
  const recent = dayRange(now, MAX_DAYS);
  const sumLast = (n) => recent.slice(-n).reduce((s, k) => s + counted(days.get(k)), 0);
  let bestDay = null;
  for (const [day, b] of days) {
    if (!b.commits) continue;
    const lines = counted(b);
    if (!bestDay || lines > bestDay.lines || (lines === bestDay.lines && day > bestDay.day)) bestDay = { day, lines };
  }
  // A streak still counts if you haven't committed yet today.
  let streak = 0;
  for (let i = recent.length - (active(recent[recent.length - 1]) ? 1 : 2); i >= 0 && active(recent[i]); i -= 1) streak += 1;
  const daily = {
    today: sumLast(1),
    last7: sumLast(7),
    last30: sumLast(30),
    activeDays: [...days.values()].filter((b) => b.commits > 0).length,
    bestDay,
    streak,
    series: recent.map((day) => ({ day, yours: days.get(day)?.yours || 0, ai: days.get(day)?.ai || 0 })),
  };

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
    daily,
    tools: [...tools.values()].sort((a, b) => b.lines - a.lines),
    biggest: biggest.slice(0, MAX_BIGGEST),
  };
}
