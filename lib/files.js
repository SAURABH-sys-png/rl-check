// Tiny glob matcher for the excludedFiles list in tracker.config.js.

function globSource(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?'; // "**/" = zero or more folders
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return re;
}

export function globToRegExp(glob, flags = '') {
  return new RegExp('^' + globSource(glob) + '$', flags);
}

export function compileFileMatchers(patterns = []) {
  const out = [];
  for (const raw of patterns) {
    const p = String(raw || '').trim().replace(/^\.\//, '');
    if (!p) continue;
    if (p.endsWith('/')) {
      // Folder at any depth: "dist/" matches "dist/a.js" and "web/dist/a.js".
      const dir = globSource(p.slice(0, -1).replace(/^\/+/, ''));
      const rx = new RegExp('^(?:.*/)?' + dir + '/.+$');
      out.push((path) => rx.test(path));
    } else if (p.includes('/')) {
      const rx = globToRegExp(p.replace(/^\/+/, ''));
      out.push((path) => rx.test(path));
    } else {
      const rx = globToRegExp(p);
      out.push((path) => rx.test(path.slice(path.lastIndexOf('/') + 1)));
    }
  }
  return out;
}

export function matchesAny(path, matchers) {
  if (!path) return false;
  for (const m of matchers) if (m(path)) return true;
  return false;
}

// Repo exclusion: "owner/name", "name", or globs, case-insensitive.
export function repoMatcher(patterns = []) {
  const rxs = patterns
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .map((p) => ({ full: p.includes('/'), rx: globToRegExp(p, 'i') }));
  return (repo) => rxs.some(({ full, rx }) => rx.test(full ? repo.nameWithOwner : repo.name));
}
