'use client';

// Hand-rolled SVG/HTML charts: no chart library to install or break.
import { useEffect, useRef, useState } from 'react';
import { fmt, fmtCompact, fmtPct, fmtShort } from '../lib/format.js';
import { niceTicks } from '../lib/scale.js';

function useWidth(ref, fallback = 640) {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = () => setWidth(Math.max(240, el.clientWidth || fallback));
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, fallback]);
  return width;
}

export function Legend({ items }) {
  return (
    <div className="legend">
      {items.map((it) => (
        <span className="legend-item" key={it.name}>
          <i className={it.line ? 'key-line' : 'swatch'} style={{ background: `var(${it.colorVar})` }} aria-hidden="true" />
          {it.name}
          {it.value != null && <b>{it.value}</b>}
        </span>
      ))}
    </div>
  );
}

// ── Line chart with crosshair + tooltip ────────────────────────────────────
export function LineChart({ labels, series, per = 'month', height = 240, formatLabel = (l) => l, formatTick = (l) => l, tickFilter }) {
  const wrapRef = useRef(null);
  const width = useWidth(wrapRef);
  const [hover, setHover] = useState(null);
  const n = labels.length;

  let body = <div className="chart-empty">No commits to plot yet.</div>;
  if (n > 0) {
    const values = series.flatMap((s) => s.values);
    const { ticks, lo, hi } = niceTicks(Math.min(0, ...values), Math.max(0, ...values), 4);
    const compactAxis = Math.max(Math.abs(lo), Math.abs(hi)) >= 10000;
    const tickText = (v) => (compactAxis ? fmtShort(v) : fmt(v));
    const labelChars = Math.max(...ticks.map((t) => tickText(t).length));
    const m = { top: 12, right: 14, bottom: 28, left: 14 + labelChars * 7 };
    const ih = height - m.top - m.bottom;
    const y = (v) => m.top + ih - ((v - lo) / (hi - lo || 1)) * ih;

    // End labels only if they don't collide; the legend covers it otherwise.
    const ends = series.map((s) => ({ s, y: y(s.values[n - 1]) }));
    const sorted = [...ends].sort((a, b) => a.y - b.y);
    const collide = sorted.some((e, i) => i > 0 && e.y - sorted[i - 1].y < 16);
    const drawEndLabels = width >= 560 && series.length <= 4 && !collide;
    if (drawEndLabels) {
      const longest = Math.max(...series.map((s) => `${s.name} ${fmtCompact(s.values[n - 1])}`.length));
      m.right = 20 + Math.ceil(longest * 7);
    }

    const iw = Math.max(10, width - m.left - m.right);
    const x = (i) => m.left + (n === 1 ? iw / 2 : (i * iw) / (n - 1));
    const pathOf = (vals) => vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
    const zeroY = y(Math.max(lo, Math.min(hi, 0)));

    // X-axis labels that never overlap.
    const maxLabels = Math.max(2, Math.floor(iw / 70));
    let idx = labels.map((_, i) => i);
    if (tickFilter) idx = idx.filter((i) => tickFilter(labels[i], i));
    if (idx.length > maxLabels) {
      const every = Math.ceil(idx.length / maxLabels);
      idx = idx.filter((_, k) => k % every === 0);
    }

    const onMove = (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / (rect.width || 1)) * width;
      const i = n === 1 ? 0 : Math.round(((px - m.left) / iw) * (n - 1));
      setHover(Math.max(0, Math.min(n - 1, i)));
    };

    const h = hover != null && hover < n ? hover : null;
    const tipLeft = h != null ? x(h) : 0;
    const flip = tipLeft > width * 0.6;

    body = (
      <>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`${series.map((s) => s.name).join(' and ')} by ${per}, ${formatLabel(labels[0])} to ${formatLabel(labels[n - 1])}`}
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => setHover(null)}
          style={{ touchAction: 'pan-y' }}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={m.left} x2={m.left + iw} y1={y(t)} y2={y(t)} className={t === 0 ? 'axis-line' : 'grid-line'} />
              <text x={m.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tick">
                {tickText(t)}
              </text>
            </g>
          ))}
          {idx.map((i) => (
            <text key={i} x={x(i)} y={height - 8} textAnchor={n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'} className="tick">
              {formatTick(labels[i], i)}
            </text>
          ))}
          {series[0] && n > 1 && (
            <path d={`${pathOf(series[0].values)} L${x(n - 1).toFixed(1)} ${zeroY.toFixed(1)} L${x(0).toFixed(1)} ${zeroY.toFixed(1)} Z`} style={{ fill: `var(${series[0].colorVar})` }} className="area" />
          )}
          {series.map((s) => (
            <path key={s.name} d={pathOf(s.values)} className="line" style={{ stroke: `var(${s.colorVar})` }} />
          ))}
          {h != null && <line x1={x(h)} x2={x(h)} y1={m.top} y2={m.top + ih} className="crosshair" />}
          {series.map((s) => {
            const i = h != null ? h : n - 1;
            return <circle key={s.name} cx={x(i)} cy={y(s.values[i])} r="4" className="dot" style={{ fill: `var(${s.colorVar})` }} />;
          })}
          {drawEndLabels &&
            ends.map(({ s, y: ey }) => (
              <text key={s.name} x={x(n - 1) + 10} y={ey} dy="0.32em" className="end-label">
                {s.name} <tspan className="end-value">{fmtCompact(s.values[n - 1])}</tspan>
              </text>
            ))}
        </svg>
        {h != null && (
          <div className="tip" style={{ left: tipLeft, top: 4, transform: flip ? 'translateX(calc(-100% - 12px))' : 'translateX(12px)' }}>
            <div className="tip-title">{formatLabel(labels[h])}</div>
            {series.map((s) => (
              <div className="tip-row" key={s.name}>
                <i className="swatch" style={{ background: `var(${s.colorVar})` }} aria-hidden="true" />
                <span>{s.name}</span>
                <b>{fmt(s.values[h])}</b>
              </div>
            ))}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="chart">
      {series.length > 1 && <Legend items={series.map((s) => ({ name: s.name, colorVar: s.colorVar, line: true }))} />}
      <div className="chart-plot" ref={wrapRef}>
        {body}
      </div>
    </div>
  );
}

// ── Horizontal bars with value at the tip ──────────────────────────────────
export function BarList({ items, limit = 10, colorVar = '--series-1', unit = 'lines', empty = 'Nothing counted yet.' }) {
  const [showAll, setShowAll] = useState(false);
  const [hover, setHover] = useState(null);
  if (!items.length) return <div className="chart-empty">{empty}</div>;
  const shown = showAll ? items : items.slice(0, limit);
  const max = Math.max(1, ...items.map((i) => Math.max(0, i.value)));

  return (
    <div className="barlist">
      {shown.map((it) => {
        const share = Math.max(0, it.value) / max;
        const w = `max(${it.value > 0 ? 3 : 0}px, calc((100% - 4.75rem) * ${share.toFixed(4)}))`;
        return (
          <div
            className={`bar-row${hover === it.key ? ' is-hover' : ''}`}
            key={it.key}
            onPointerEnter={() => setHover(it.key)}
            onPointerLeave={() => setHover(null)}
          >
            <div className="bar-label" title={it.label}>
              {it.href ? (
                <a href={it.href} target="_blank" rel="noreferrer">
                  {it.label}
                </a>
              ) : (
                it.label
              )}
              {it.badge && <span className="badge">{it.badge}</span>}
            </div>
            <div className="bar-track">
              <div className="bar" style={{ width: w, background: `var(${colorVar})` }} />
              <span className="bar-value">{fmtCompact(it.value)}</span>
              {hover === it.key && (
                <div className="tip bar-tip" style={{ left: `calc((100% - 4.75rem) * ${share.toFixed(4)})` }}>
                  <div className="tip-title">{it.label}</div>
                  <div className="tip-row">
                    <span>{unit}</span>
                    <b>{fmt(it.value)}</b>
                  </div>
                  {it.detail && <div className="tip-row muted">{it.detail}</div>}
                </div>
              )}
            </div>
          </div>
        );
      })}
      {items.length > limit && (
        <button type="button" className="btn ghost small" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
    </div>
  );
}

// ── One whole split into parts (You vs AI-assisted) ───────────────────────
export function SplitBar({ parts }) {
  const positive = parts.map((p) => ({ ...p, v: Math.max(0, p.value) }));
  const total = positive.reduce((s, p) => s + p.v, 0);
  if (!total) return null;
  const label = positive.map((p) => `${p.label}: ${fmt(p.value)} lines (${fmtPct(p.v / total)})`).join(', ');
  return (
    <div className="split-wrap">
      <div className="split" role="img" aria-label={label}>
        {positive
          .filter((p) => p.v > 0)
          .map((p) => {
            const share = p.v / total;
            return (
              <div
                key={p.label}
                className="split-part"
                style={{ flexGrow: share, background: `var(${p.colorVar})` }}
                title={`${p.label}: ${fmt(p.value)} lines (${fmtPct(share)})`}
              >
                {share >= 0.1 && <span className="split-label">{fmtPct(share)}</span>}
              </div>
            );
          })}
      </div>
      <Legend items={parts.map((p) => ({ name: p.label, colorVar: p.colorVar, value: `${fmt(p.value)} · ${fmtPct(Math.max(0, p.value) / total)}` }))} />
    </div>
  );
}
