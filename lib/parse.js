// Turns "https://github.com/octocat", "github.com/octocat/repo", "@octocat"
// or "octocat" into "octocat". Returns '' if it isn't a usable username.

const RESERVED = new Set([
  'orgs', 'settings', 'login', 'logout', 'signup', 'explore', 'topics', 'trending',
  'marketplace', 'features', 'pricing', 'about', 'notifications', 'new', 'search',
  'sponsors', 'apps', 'enterprise', 'issues', 'pulls', 'codespaces', 'collections',
]);

export function parseGithubUser(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  s = s.replace(/^@/, '');
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/?#\s]+)/i);
  if (m) s = m[1];
  else if (/[/:]/.test(s)) return '';
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})$/.test(s)) return '';
  if (RESERVED.has(s.toLowerCase())) return '';
  return s;
}
