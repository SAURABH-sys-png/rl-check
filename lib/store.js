// Browser-side cache (localStorage). Every call is wrapped: storage can be
// full, disabled, or missing, and the dashboard must keep working anyway.
const P = 'loc:v1:';

function read(key) {
  try {
    const v = window.localStorage.getItem(P + key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}

function write(key, value) {
  try {
    window.localStorage.setItem(P + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function remove(key) {
  try {
    window.localStorage.removeItem(P + key);
  } catch {
    /* ignore */
  }
}

function keysWithPrefix(prefix) {
  const out = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(P + prefix)) out.push(k.slice(P.length));
    }
  } catch {
    /* ignore */
  }
  return out;
}

const u = (login) => String(login || '').toLowerCase();

export const loadSettings = () => read('settings') || {};
export const saveSettings = (s) => write('settings', s);

export const loadPassword = () => read('pw') || '';
export const savePassword = (pw) => write('pw', pw);
export const clearPassword = () => remove('pw');

export const loadLastUser = () => read('lastUser') || '';
export const saveLastUser = (login) => write('lastUser', login);

// Repo include/exclude choices: { "owner/name": true (excluded) | false (included) }
export const loadExcludedOverrides = (login) => read(`ex:${u(login)}`) || {};
export const saveExcludedOverrides = (login, map) => write(`ex:${u(login)}`, map);

export const loadRepo = (login, name) => read(`repo:${u(login)}:${name}`);

export function saveRepo(login, name, data) {
  if (write(`repo:${u(login)}:${name}`, data)) return true;
  // Out of space: drop other users' caches and try once more.
  for (const k of keysWithPrefix('repo:')) if (!k.startsWith(`repo:${u(login)}:`)) remove(k);
  return write(`repo:${u(login)}:${name}`, data);
}

export function clearRepoCache(login) {
  for (const k of keysWithPrefix(`repo:${u(login)}:`)) remove(k);
}
