// Server-only: merges tracker.config.js with environment variables.
import baseConfig from '../tracker.config.js';
import { CACHE_VERSION } from './commit-format.js';
import { hashString } from './util.js';

export function getConfig() {
  const envExclude = (process.env.EXCLUDED_REPOS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    ...baseConfig,
    repos: { ...baseConfig.repos, exclude: [...(baseConfig.repos?.exclude || []), ...envExclude] },
  };
}

// Changes whenever the counting rules change, so browsers drop stale caches.
export function configVersion(cfg) {
  const relevant = { v: CACHE_VERSION, counting: cfg.counting, ai: cfg.ai };
  return hashString(JSON.stringify(relevant, (_k, v) => (v instanceof RegExp ? v.toString() : v)));
}
