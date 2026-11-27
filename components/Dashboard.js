'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { aggregate } from '../lib/aggregate.js';
import { latestDate, mergeCommits } from '../lib/commit-format.js';
import { fmt, fmtDate, fmtDay, fmtMonth, minutesUntil, plural } from '../lib/format.js';
import { parseGithubUser } from '../lib/parse.js';
import * as store from '../lib/store.js';
import { mapLimit } from '../lib/util.js';
import { BarList, LineChart, SplitBar } from './charts.js';

const REPO_CONCURRENCY = 3;
const FALLBACK_SETTINGS = {
  excludeAI: true,
  excludeGenerated: true,
  countMode: 'additions',
  scope: 'all',
  includeForks: false,
  timeMode: 'monthly',
  dayRange: 30,
};
const DAY_RANGES = [
  [30, '30 days'],
  [90, '90 days'],
  [365, '1 year'],
];
const FATAL = new Set(['BAD_PASSWORD', 'RATE_LIMITED', 'BAD_TOKEN', 'NO_TOKEN']);
const ACTIVE = new Set(['queued', 'scanning']);

export default function Dashboard() {
  const [meta, setMeta] = useState(null);
  const [bootError, setBootError] = useState('');
  const [settings, setSettings] = useState(FALLBACK_SETTINGS);
  const [input, setInput] = useState('');
  const [needPassword, setNeedPassword] = useState(false);
  const [pwInput, setPwInput] = useState('');
  const [profile, setProfile] = useState(null);
  const [repos, setRepos] = useState([]);
  const [repoData, setRepoData] = useState({});
  const [excluded, setExcluded] = useState(() => new Set());
  const [phase, setPhase] = useState('idle'); // idle | listing | scanning | done
  const [error, setError] = useState(null);
  const [rateLimit, setRateLimit] = useState(null);
  const [repoQuery, setRepoQuery] = useState('');

  const passwordRef = useRef('');
  const runRef = useRef(0);
  const ctxRef = useRef(null);
  const bootedRef = useRef(false);

  // ── API ──────────────────────────────────────────────────────────────────
  const api = useCallback(async (path) => {
    const headers = {};
    if (passwordRef.current) headers['x-dashboard-password'] = encodeURIComponent(passwordRef.current);
    let res;
    try {
      res = await fetch(path, { headers });
    } catch {
      const e = new Error('Could not reach the server. Check your connection and try again.');
      e.code = 'NETWORK';
      throw e;
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    if (!res.ok) {
      const msg = body?.error || (res.status === 504 ? 'The server took too long on this repo. Retry it from the repo list.' : `Request failed (${res.status}).`);
      const e = new Error(msg);
      e.code = body?.code || `HTTP_${res.status}`;
      throw e;
    }
    return body;
  }, []);

  const handleError = useCallback((e) => {
    if (e.code === 'BAD_PASSWORD') {
      const hadOne = !!passwordRef.current;
      passwordRef.current = '';
      store.clearPassword();
      setNeedPassword(true);
      setError({ message: hadOne ? 'That password is wrong.' : 'This dashboard is password-protected.', code: e.code });
      return;
    }
    setError({ message: e.message, code: e.code });
  }, []);

  const patchRepo = useCallback((name, patch) => {
    setRepoData((prev) => ({ ...prev, [name]: { ...prev[name], ...patch } }));
  }, []);

  // ── Scanning ─────────────────────────────────────────────────────────────
  const scanRepo = useCallback(
    async (repo, ctx, run) => {
      const name = repo.nameWithOwner;
      let cached = store.loadRepo(ctx.login, name);
      if (cached && (cached.cfg !== ctx.cfg || cached.authorId !== ctx.authorId || !Array.isArray(cached.commits))) cached = null;
      if (cached && cached.pushedAt === repo.pushedAt) {
        patchRepo(name, { status: 'done', commits: cached.commits, cached: true, error: '' });
        return;
      }
      const base = cached?.commits || [];
      patchRepo(name, { status: 'scanning', commits: base.length ? base : null, progress: 0, error: '' });
      const since = base.length ? latestDate(base) : null; // only fetch what's new
      const fresh = [];
      let cursor = null;
      do {
        const qs = new URLSearchParams({ repo: name, authorId: ctx.authorId });
        if (since) qs.set('since', since);
        if (cursor) qs.set('cursor', cursor);
        const res = await api(`/api/commits?${qs.toString()}`);
        if (run !== runRef.current) return;
        fresh.push(...(res.commits || []));
        if (res.rateLimit) setRateLimit(res.rateLimit);
        cursor = res.nextCursor || null;
        if (cursor) patchRepo(name, { progress: fresh.length });
      } while (cursor);
      const merged = mergeCommits(base, fresh);
      store.saveRepo(ctx.login, name, { cfg: ctx.cfg, authorId: ctx.authorId, pushedAt: repo.pushedAt, commits: merged });
      patchRepo(name, { status: 'done', commits: merged, cached: false, progress: 0 });
    },
    [api, patchRepo],
  );

  const runQueue = useCallback(
    async (targets, ctx, run) => {
      let stopped = false;
      await mapLimit(targets, REPO_CONCURRENCY, async (repo) => {
        if (stopped || run !== runRef.current) return;
        try {
          await scanRepo(repo, ctx, run);
        } catch (e) {
          if (run !== runRef.current) return;
          patchRepo(repo.nameWithOwner, { status: 'error', error: e.message });
          if (FATAL.has(e.code) && !stopped) {
            stopped = true;
            handleError(e);
          }
        }
      });
      if (stopped) {
        setRepoData((prev) => {
          const next = { ...prev };
          for (const r of targets) {
            const d = next[r.nameWithOwner];
            if (d && ACTIVE.has(d.status)) next[r.nameWithOwner] = { ...d, status: 'paused' };
          }
          return next;
        });
      }
    },
    [scanRepo, patchRepo, handleError],
  );

  const scan = useCallback(
    async (raw, s, { full = false } = {}) => {
      const login = parseGithubUser(raw);
      if (!login) {
        setError({ message: 'Paste a GitHub profile URL like https://github.com/yourname', code: 'BAD_INPUT' });
        return;
      }
      const run = ++runRef.current;
      setError(null);
      setPhase('listing');
      let data;
      try {
        const qs = new URLSearchParams({ user: login, scope: s.scope, forks: s.includeForks ? '1' : '0' });
        data = await api(`/api/repos?${qs.toString()}`);
      } catch (e) {
        if (run === runRef.current) {
          handleError(e);
          setPhase(ctxRef.current ? 'done' : 'idle');
        }
        return;
      }
      if (run !== runRef.current) return;

      const ctx = { login: data.profile.login, authorId: data.profile.id, cfg: data.configVersion };
      ctxRef.current = ctx;
      if (data.rateLimit) setRateLimit(data.rateLimit);
      if (full) store.clearRepoCache(ctx.login);

      const overrides = store.loadExcludedOverrides(ctx.login);
      const ex = new Set(data.repos.filter((r) => overrides[r.nameWithOwner] ?? r.defaultExcluded).map((r) => r.nameWithOwner));
      const initial = {};
      for (const r of data.repos) {
        if (r.empty) {
          initial[r.nameWithOwner] = { status: 'empty', commits: [] };
        } else if (ex.has(r.nameWithOwner)) {
          const c = store.loadRepo(ctx.login, r.nameWithOwner);
          const fresh = c && c.cfg === ctx.cfg && c.authorId === ctx.authorId && c.pushedAt === r.pushedAt;
          initial[r.nameWithOwner] = fresh ? { status: 'done', commits: c.commits, cached: true } : { status: 'skipped', commits: null };
        } else {
          initial[r.nameWithOwner] = { status: 'queued', commits: null };
        }
      }
      setProfile({ ...data.profile, privateAccess: data.privateAccess });
      setRepos(data.repos);
      setExcluded(ex);
      setRepoData(initial);
      setInput(`https://github.com/${ctx.login}`);
      store.saveLastUser(ctx.login);
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('u', ctx.login);
        window.history.replaceState(null, '', url.toString());
      } catch {
        /* ignore */
      }

      setPhase('scanning');
      await runQueue(
        data.repos.filter((r) => !r.empty && !ex.has(r.nameWithOwner)),
        ctx,
        run,
      );
      if (run === runRef.current) setPhase('done');
    },
    [api, handleError, runQueue],
  );

  // ── Boot ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    (async () => {
      let m;
      try {
        const r = await fetch('/api/meta');
        m = await r.json();
      } catch {
        setBootError('Could not reach the server API. If you are running locally, is `npm run dev` still running?');
        return;
      }
      setMeta(m);
      const s = { ...FALLBACK_SETTINGS, ...(m.defaults || {}), ...store.loadSettings() };
      setSettings(s);
      const pw = store.loadPassword();
      passwordRef.current = pw;
      if (m.passwordRequired && !pw) setNeedPassword(true);
      const fromUrl = new URLSearchParams(window.location.search).get('u');
      const who = fromUrl || store.loadLastUser() || m.defaultUser || '';
      if (who) setInput(/github\.com/i.test(who) ? who : `https://github.com/${who}`);
      if (who && m.tokenConfigured && (!m.passwordRequired || pw)) scan(who, s);
    })();
  }, [scan]);

  // ── Actions ──────────────────────────────────────────────────────────────
  const updateSettings = (patch) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    store.saveSettings(next);
    if (('scope' in patch || 'includeForks' in patch) && ctxRef.current) scan(ctxRef.current.login, next);
  };

  const submitPassword = (e) => {
    e.preventDefault();
    if (!pwInput) return;
    passwordRef.current = pwInput;
    store.savePassword(pwInput);
    setPwInput('');
    setNeedPassword(false);
    setError(null);
    if (input) scan(input, settings);
  };

  const scanSome = (list) => {
    const ctx = ctxRef.current;
    if (!ctx || !list.length) return;
    setRepoData((prev) => {
      const next = { ...prev };
      for (const r of list) next[r.nameWithOwner] = { ...next[r.nameWithOwner], status: 'queued', error: '' };
      return next;
    });
    runQueue(list, ctx, runRef.current);
  };

  const needsData = (r) => {
    const st = repoData[r.nameWithOwner]?.status;
    return !r.empty && !ACTIVE.has(st) && st !== 'done';
  };

  const setTracked = (list, track) => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const overrides = store.loadExcludedOverrides(ctx.login);
    const next = new Set(excluded);
    for (const r of list) {
      if (track) next.delete(r.nameWithOwner);
      else next.add(r.nameWithOwner);
      overrides[r.nameWithOwner] = !track;
    }
    store.saveExcludedOverrides(ctx.login, overrides);
    setExcluded(next);
    if (track) scanSome(list.filter(needsData));
  };

  const fullRescan = () => {
    if (ctxRef.current) scan(ctxRef.current.login, settings, { full: true });
  };

  // ── Derived ──────────────────────────────────────────────────────────────
  const stats = useMemo(
    () => (repos.length ? aggregate({ repos, repoData, excluded, settings }) : null),
    [repos, repoData, excluded, settings],
  );

  const progress = useMemo(() => {
    let total = 0;
    let finished = 0;
    let failed = 0;
    let commitsSoFar = 0;
    for (const r of repos) {
      if (r.empty || excluded.has(r.nameWithOwner)) continue;
      total += 1;
      const d = repoData[r.nameWithOwner];
      if (d?.status === 'done') finished += 1;
      if (d?.status === 'error' || d?.status === 'paused') failed += 1;
      commitsSoFar += d?.progress || 0;
    }
    return { total, finished, failed, commitsSoFar, busy: phase === 'listing' || total - finished - failed > 0 };
  }, [repos, repoData, excluded, phase]);

  const timeSeries = useMemo(() => {
    if (!stats) return null;
    const daily = settings.timeMode === 'daily';
    const rows = daily ? stats.daily.series.slice(-(settings.dayRange || 30)) : stats.months;
    const labels = rows.map((r) => (daily ? r.day : r.month));
    let yours = rows.map((r) => r.yours);
    let ai = rows.map((r) => r.ai);
    if (settings.timeMode === 'cumulative') {
      const run = (arr) => {
        let s = 0;
        return arr.map((v) => (s += v));
      };
      yours = run(yours);
      ai = run(ai);
    }
    const series = [{ name: 'You', colorVar: '--series-1', values: yours }];
    if (stats.ai !== 0 || stats.aiCommits > 0) series.push({ name: 'AI-assisted', colorVar: '--series-2', values: ai });
    return { labels, series, daily };
  }, [stats, settings.timeMode, settings.dayRange]);

  const filteredRows = useMemo(() => {
    if (!stats) return [];
    const q = repoQuery.trim().toLowerCase();
    return q ? stats.byRepo.filter((r) => r.name.toLowerCase().includes(q)) : stats.byRepo;
  }, [stats, repoQuery]);

  const failedRepos = repos.filter((r) => !excluded.has(r.nameWithOwner) && ['error', 'paused'].includes(repoData[r.nameWithOwner]?.status));
  const trackedCount = repos.filter((r) => !excluded.has(r.nameWithOwner) && !r.empty).length;
  const unit = settings.countMode === 'net' ? 'net lines' : 'lines';
  const resetMins = rateLimit?.resetAt ? minutesUntil(rateLimit.resetAt) : null;

  // ── Render ───────────────────────────────────────────────────────────────
  return (
    <main className="page">
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            {'</>'}
          </span>
          <div>
            <h1>Lines of code</h1>
            <p className="muted">What you’ve written on GitHub, without lockfiles or AI commits.</p>
          </div>
        </div>
        {rateLimit && (
          <div className="ratelimit muted" title="GitHub GraphQL points left this hour">
            API {fmt(rateLimit.remaining)}
            {rateLimit.limit ? ` / ${fmt(rateLimit.limit)}` : ''}
            {resetMins != null && resetMins > 0 ? ` · resets in ${resetMins}m` : ''}
          </div>
        )}
      </header>

      {bootError && <Notice kind="error">{bootError}</Notice>}
      {meta && !meta.tokenConfigured && (
        <Notice kind="warn">
          <b>GITHUB_TOKEN isn’t set.</b> Run <code>./setup.sh</code>, or add it in Vercel → Project → Settings → Environment Variables, then redeploy.
        </Notice>
      )}

      <section className="card controls">
        <form
          className="url-form"
          onSubmit={(e) => {
            e.preventDefault();
            scan(input, settings);
          }}
        >
          <label htmlFor="gh-url" className="label">
            GitHub profile URL
          </label>
          <div className="url-row">
            <input
              id="gh-url"
              type="text"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="https://github.com/yourname"
              value={input}
              onChange={(e) => setInput(e.target.value)}
            />
            <button type="submit" className="btn primary" disabled={phase === 'listing' || needPassword}>
              {phase === 'listing' ? 'Loading repos…' : profile ? 'Rescan' : 'Count my lines'}
            </button>
          </div>
        </form>

        {needPassword && (
          <form className="pw-form" onSubmit={submitPassword}>
            <label htmlFor="dash-pw" className="label">
              Dashboard password
            </label>
            <div className="url-row">
              <input id="dash-pw" type="password" autoComplete="current-password" value={pwInput} onChange={(e) => setPwInput(e.target.value)} placeholder="The DASHBOARD_PASSWORD you set" />
              <button type="submit" className="btn">
                Unlock
              </button>
            </div>
          </form>
        )}

        <div className="toggles">
          <Toggle checked={settings.excludeAI} onChange={(v) => updateSettings({ excludeAI: v })} label="Leave out AI-assisted commits" />
          <Toggle checked={settings.excludeGenerated} onChange={(v) => updateSettings({ excludeGenerated: v })} label="Leave out lockfiles & generated files" />
          <Toggle checked={settings.includeForks} onChange={(v) => updateSettings({ includeForks: v })} label="Include forks" />
        </div>
        <div className="toggles">
          <Segmented
            label="Count"
            value={settings.countMode}
            onChange={(v) => updateSettings({ countMode: v })}
            options={[
              ['additions', 'Lines added'],
              ['net', 'Net (added − deleted)'],
            ]}
          />
          <Segmented
            label="Repos"
            value={settings.scope}
            onChange={(v) => updateSettings({ scope: v })}
            options={[
              ['all', 'All I can access'],
              ['owned', 'Only mine'],
            ]}
          />
        </div>
      </section>

      {error && <Notice kind="error">{error.message}</Notice>}

      {!profile && phase === 'idle' && !bootError && (
        <section className="card empty">
          <h2>How it works</h2>
          <ol>
            <li>Paste your GitHub profile URL and press <b>Count my lines</b>.</li>
            <li>Every repo is scanned for commits authored by your account on its default branch. Merge commits are skipped.</li>
            <li>Lockfiles and build output are subtracted, and commits with an AI co-author (Claude, Copilot, Cursor…) are counted separately.</li>
            <li>Untick any repo you don’t want counted. Results are cached in this browser, so the next visit only fetches new commits.</li>
          </ol>
        </section>
      )}

      {profile && stats && (
        <>
          <section className="card hero">
            <div className="profile">
              {profile.avatarUrl && <img src={profile.avatarUrl} alt="" width="40" height="40" />}
              <div>
                <a href={profile.url} target="_blank" rel="noreferrer" className="profile-name">
                  {profile.name || profile.login}
                </a>
                <div className="muted small">
                  @{profile.login} · {profile.privateAccess ? 'includes private repos your token can read' : 'public repos only (the token belongs to another account)'}
                </div>
              </div>
            </div>

            <div className="hero-figure">{fmt(stats.total)}</div>
            <p className="hero-sub">
              {settings.countMode === 'net' ? 'net lines' : 'lines written'} across {plural(stats.reposCounted, 'repo')} and {plural(stats.commitsCounted, 'commit')}
              {stats.firstDate ? `, since ${fmtMonth(stats.firstDate.slice(0, 7))}` : ''}
            </p>

            <div className="day-stats">
              <DayStat label="Today" value={fmt(stats.daily.today)} />
              <DayStat label="Last 7 days" value={fmt(stats.daily.last7)} />
              <DayStat label="Last 30 days" value={fmt(stats.daily.last30)} />
              <DayStat label="Daily average" value={fmt(stats.daily.activeDays ? stats.total / stats.daily.activeDays : 0)} note={`over ${plural(stats.daily.activeDays, 'active day')}`} />
              <DayStat label="Best day" value={stats.daily.bestDay ? fmt(stats.daily.bestDay.lines) : '—'} note={stats.daily.bestDay ? fmtDay(stats.daily.bestDay.day) : ''} />
              <DayStat label="Streak" value={plural(stats.daily.streak, 'day')} note="days in a row with commits" />
            </div>

            {progress.busy && (
              <div className="progress" role="status">
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${progress.total ? (100 * progress.finished) / progress.total : 0}%` }} />
                </div>
                <span className="muted small">
                  {phase === 'listing' ? 'Loading repos…' : `Scanning ${fmt(progress.finished)} of ${fmt(progress.total)} repos`}
                  {progress.commitsSoFar ? ` · ${fmt(progress.commitsSoFar)} commits in big repos so far` : ''}
                </span>
              </div>
            )}

            <SplitBar
              parts={[
                { label: 'You', value: stats.yours, colorVar: '--series-1' },
                { label: 'AI-assisted', value: stats.ai, colorVar: '--series-2' },
              ]}
            />
            <p className="fine muted">
              {settings.excludeAI ? 'AI-assisted lines are shown here but left out of the total.' : 'AI-assisted lines are included in the total.'}
              {settings.excludeGenerated && stats.skippedGenerated > 0 ? ` ${fmt(stats.skippedGenerated)} lines of lockfiles and generated files were left out.` : ''}
            </p>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>{{ daily: 'Lines per day', cumulative: 'Total over time' }[settings.timeMode] || 'Lines per month'}</h2>
              <div className="card-tools">
                {settings.timeMode === 'daily' && (
                  <Segmented small label="Range" value={settings.dayRange || 30} onChange={(v) => updateSettings({ dayRange: v })} options={DAY_RANGES} />
                )}
                <Segmented
                  small
                  value={settings.timeMode}
                  onChange={(v) => updateSettings({ timeMode: v })}
                  options={[
                    ['daily', 'Daily'],
                    ['monthly', 'Monthly'],
                    ['cumulative', 'Cumulative'],
                  ]}
                />
              </div>
            </div>
            {timeSeries && timeSeries.daily && (
              <LineChart
                per="day"
                labels={timeSeries.labels}
                series={timeSeries.series}
                formatLabel={(l) => fmtDay(l)}
                formatTick={(l) => (timeSeries.labels.length > 90 ? fmtMonth(l.slice(0, 7), true) : fmtDay(l, true))}
                tickFilter={timeSeries.labels.length > 90 ? (l) => l.endsWith('-01') : undefined}
              />
            )}
            {timeSeries && !timeSeries.daily && (
              <LineChart
                labels={timeSeries.labels}
                series={timeSeries.series}
                formatLabel={(l) => fmtMonth(l)}
                formatTick={(l) => (timeSeries.labels.length > 18 ? l.slice(0, 4) : fmtMonth(l, true))}
                tickFilter={timeSeries.labels.length > 18 ? (l, i) => i === 0 || l.endsWith('-01') : undefined}
              />
            )}
            {timeSeries && timeSeries.labels.length > 0 && (
              <details className="table-view">
                <summary>View as table</summary>
                <div className="table-wrap short">
                  <table>
                    <thead>
                      <tr>
                        <th>{timeSeries.daily ? 'Day' : 'Month'}</th>
                        {timeSeries.series.map((s) => (
                          <th key={s.name} className="num">
                            {s.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...timeSeries.labels.keys()].reverse().map((i) => (
                        <tr key={timeSeries.labels[i]}>
                          <td>{timeSeries.daily ? fmtDay(timeSeries.labels[i]) : fmtMonth(timeSeries.labels[i])}</td>
                          {timeSeries.series.map((s) => (
                            <td key={s.name} className="num">
                              {fmt(s.values[i])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
          </section>

          <div className="grid">
            <section className="card">
              <div className="card-head">
                <h2>By repo</h2>
              </div>
              <BarList
                unit={unit}
                items={stats.byRepo
                  .filter((r) => !r.excluded && r.commits > 0)
                  .map((r) => ({
                    key: r.name,
                    label: r.repo.owner.toLowerCase() === profile.login.toLowerCase() ? r.repo.name : r.name,
                    href: r.repo.url,
                    value: r.lines,
                    badge: r.repo.isPrivate ? 'private' : null,
                    detail: plural(r.commits, 'commit'),
                  }))}
              />
            </section>

            <section className="card">
              <div className="card-head">
                <h2>By language</h2>
              </div>
              <p className="caption muted">Each repo’s lines count toward its main language.</p>
              <BarList unit={unit} items={stats.languages.map((l) => ({ key: l.name, label: l.name, value: l.lines }))} />
            </section>

            {stats.tools.length > 0 && (
              <section className="card">
                <div className="card-head">
                  <h2>AI-assisted, by tool</h2>
                </div>
                <p className="caption muted">Commits with an AI co-author, marker or bot. {settings.excludeAI ? 'Not in your total.' : 'Included in your total.'}</p>
                <BarList unit={unit} colorVar="--series-2" items={stats.tools.map((t) => ({ key: t.name, label: t.name, value: t.lines, detail: plural(t.commits, 'commit') }))} />
              </section>
            )}

            <section className="card">
              <div className="card-head">
                <h2>Biggest commits</h2>
              </div>
              <p className="caption muted">Check these if the total looks too high. Untick a repo or add a pattern to tracker.config.js.</p>
              {stats.biggest.length ? (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th className="num">{settings.countMode === 'net' ? 'Net' : 'Lines'}</th>
                        <th>Repo</th>
                        <th>Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.biggest.map((b) => (
                        <tr key={b.repo + b.sha}>
                          <td className="num">
                            <a href={`https://github.com/${b.repo}/commit/${b.sha}`} target="_blank" rel="noreferrer">
                              {fmt(b.lines)}
                            </a>
                          </td>
                          <td className="truncate">
                            {b.repo.split('/')[1]}
                            {b.tool && <span className="badge">{b.tool}</span>}
                          </td>
                          <td className="muted nowrap">{fmtDate(b.date)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="chart-empty">Nothing counted yet.</div>
              )}
            </section>
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Repos</h2>
              <span className="muted small">
                {fmt(trackedCount)} of {fmt(repos.length)} tracked
              </span>
            </div>
            <div className="table-tools">
              <input type="search" placeholder="Filter repos" value={repoQuery} onChange={(e) => setRepoQuery(e.target.value)} aria-label="Filter repos" />
              <button type="button" className="btn small" onClick={() => setTracked(filteredRows.map((r) => r.repo).filter((r) => !r.empty), true)}>
                Track {repoQuery ? 'shown' : 'all'}
              </button>
              <button type="button" className="btn small" onClick={() => setTracked(filteredRows.map((r) => r.repo), false)}>
                Untrack {repoQuery ? 'shown' : 'all'}
              </button>
              {failedRepos.length > 0 && (
                <button type="button" className="btn small" onClick={() => scanSome(failedRepos)}>
                  Retry {failedRepos.length} failed
                </button>
              )}
            </div>
            <div className="table-wrap tall">
              <table className="repo-table">
                <thead>
                  <tr>
                    <th className="check">Track</th>
                    <th>Repo</th>
                    <th className="num">{settings.countMode === 'net' ? 'Net' : 'Lines'}</th>
                    <th className="num">Commits</th>
                    <th className="num">AI lines</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((row) => {
                    const hasData = Array.isArray(repoData[row.name]?.commits);
                    return (
                      <tr key={row.name} className={row.excluded ? 'is-excluded' : ''}>
                        <td className="check">
                          <input
                            type="checkbox"
                            checked={!row.excluded}
                            disabled={row.repo.empty}
                            onChange={() => setTracked([row.repo], row.excluded)}
                            aria-label={`Track ${row.name}`}
                          />
                        </td>
                        <td className="truncate">
                          <a href={row.repo.url} target="_blank" rel="noreferrer">
                            {row.name}
                          </a>
                          {row.repo.isPrivate && <span className="badge">private</span>}
                          {row.repo.isFork && <span className="badge">fork</span>}
                          {row.repo.isArchived && <span className="badge">archived</span>}
                        </td>
                        <td className="num">{hasData ? fmt(row.lines) : '—'}</td>
                        <td className="num">{hasData ? fmt(row.commits) : '—'}</td>
                        <td className="num">{hasData ? fmt(row.aiLines) : '—'}</td>
                        <td>
                          <Status row={row} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <footer className="footer muted">
            <p>
              <b>How it counts.</b> Commits on each repo’s default branch whose author is linked to your GitHub account (add every email you commit with under GitHub → Settings → Emails). Merge commits are skipped, and a commit pushed to two repos counts once. For commits of {fmt(meta?.inspectFilesAbove ?? 100)}+ changed lines, lockfiles and generated files are subtracted file by file.
            </p>
            <p>
              <b>AI detection</b> only catches commits that say so: a Co-authored-by trailer, a “Generated with …” line, or an author name like “You (aider)”. Code an assistant wrote that you committed under your own name looks the same as code you typed.
            </p>
            <div className="footer-actions">
              <button type="button" className="btn small" onClick={fullRescan} disabled={progress.busy}>
                Clear cache &amp; rescan everything
              </button>
            </div>
          </footer>
        </>
      )}
    </main>
  );
}

// ── Small pieces ───────────────────────────────────────────────────────────
function DayStat({ label, value, note }) {
  return (
    <div className="day-stat" title={note || undefined}>
      <span className="day-stat-label muted">{label}</span>
      <b className="day-stat-value">{value}</b>
      {note && <span className="day-stat-note muted">{note}</span>}
    </div>
  );
}

function Notice({ kind = 'info', children }) {
  return (
    <div className={`notice notice-${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <span className="notice-icon" aria-hidden="true">
        {kind === 'error' ? '!' : 'i'}
      </span>
      <div>{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange, label }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}

function Segmented({ label, value, onChange, options, small }) {
  return (
    <div className={`segmented${small ? ' small' : ''}`} role="radiogroup" aria-label={label}>
      {label && <span className="seg-label muted">{label}</span>}
      <div className="seg-buttons">
        {options.map(([v, text]) => (
          <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

function Status({ row }) {
  const map = {
    done: row.excluded ? 'Not tracked' : 'Counted',
    scanning: row.progress ? `Scanning · ${fmt(row.progress)}` : 'Scanning…',
    queued: 'Waiting',
    skipped: 'Not tracked',
    empty: 'Empty repo',
    paused: 'Paused',
    error: 'Failed',
  };
  const text = map[row.status] || row.status;
  const cls = row.status === 'error' ? 'status-error' : ACTIVE.has(row.status) ? 'status-active' : '';
  return (
    <span className={`status ${cls}`} title={row.error || undefined}>
      {row.status === 'error' && (
        <span className="status-icon" aria-hidden="true">
          !
        </span>
      )}
      {text}
      {row.status === 'error' && row.error && <span className="status-detail">{row.error}</span>}
    </span>
  );
}
