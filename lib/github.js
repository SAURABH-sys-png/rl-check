// Server-only: talks to GitHub with GITHUB_TOKEN. Never import from the browser.
import { detectAI } from './ai.js';
import { compileFileMatchers, matchesAny, repoMatcher } from './files.js';
import { C } from './commit-format.js';
import { mapLimit } from './util.js';

const API = 'https://api.github.com';
const MAX_REPO_PAGES = 10; // 1,000 repos
const START_PAGE_SIZE = 50;
const MIN_PAGE_SIZE = 5;
const FILE_INSPECT_CONCURRENCY = 4;

let fetchImpl = (...args) => fetch(...args);
export function __setFetchForTests(fn) {
  fetchImpl = fn || ((...args) => fetch(...args));
}

export class GitHubError extends Error {
  constructor(message, status = 500, code = 'GITHUB') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function getToken() {
  const t = (process.env.GITHUB_TOKEN || '').trim();
  if (!t) {
    throw new GitHubError(
      'GITHUB_TOKEN is not set. Run ./setup.sh, or add it in Vercel → Project → Settings → Environment Variables and redeploy.',
      500,
      'NO_TOKEN',
    );
  }
  return t;
}

function ghHeaders(extra = {}) {
  return {
    Authorization: `Bearer ${getToken()}`,
    'User-Agent': 'github-loc-tracker',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
}

function resetText(resetAt) {
  if (!resetAt) return 'Try again in a few minutes.';
  const d = typeof resetAt === 'number' ? new Date(resetAt * 1000) : new Date(resetAt);
  if (Number.isNaN(d.getTime())) return 'Try again in a few minutes.';
  const mins = Math.max(1, Math.ceil((d.getTime() - Date.now()) / 60000));
  return `It resets in about ${mins} minute${mins === 1 ? '' : 's'}; already-scanned repos stay cached.`;
}

export async function graphql(query, variables) {
  const res = await fetchImpl(`${API}/graphql`, {
    method: 'POST',
    headers: ghHeaders({ 'Content-Type': 'application/json', Accept: 'application/json' }),
    body: JSON.stringify({ query, variables }),
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status === 401) {
    throw new GitHubError(
      'GitHub rejected the token (401 Bad credentials). It may be expired or mistyped; create a new one and update GITHUB_TOKEN.',
      502,
      'BAD_TOKEN',
    );
  }
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers?.get?.('x-ratelimit-remaining');
    const msg = body?.message || '';
    if (res.status === 429 || remaining === '0' || /rate limit/i.test(msg)) {
      throw new GitHubError(`GitHub rate limit reached. ${resetText(Number(res.headers?.get?.('x-ratelimit-reset')))}`, 429, 'RATE_LIMITED');
    }
    throw new GitHubError(msg || 'GitHub refused the request (403). Check the token permissions.', 403, 'FORBIDDEN');
  }
  if (!res.ok) {
    const upstream = res.status >= 500;
    throw new GitHubError(
      `GitHub API error ${res.status}${body?.message ? `: ${body.message}` : ''}`,
      upstream ? 502 : res.status,
      upstream ? 'UPSTREAM' : 'GITHUB',
    );
  }
  if (!body) throw new GitHubError('GitHub returned an unreadable response.', 502, 'UPSTREAM');

  if (body.errors?.length) {
    const e = body.errors[0];
    if (e.type === 'RATE_LIMITED') {
      throw new GitHubError(`GitHub rate limit reached. ${resetText(body.data?.rateLimit?.resetAt)}`, 429, 'RATE_LIMITED');
    }
    if (/timeout|timed out|something went wrong/i.test(e.message || '')) {
      throw new GitHubError('GitHub timed out on a large page of commits.', 502, 'TIMEOUT');
    }
    // Partial data (e.g. one SAML-protected org repo) is still useful: keep it.
    if (!body.data) {
      const forbidden = e.type === 'FORBIDDEN' || /resource not accessible/i.test(e.message || '');
      throw new GitHubError(e.message || 'GitHub GraphQL error', forbidden ? 403 : 502, forbidden ? 'FORBIDDEN' : 'GITHUB');
    }
  }
  return body;
}

// ── Repositories ───────────────────────────────────────────────────────────

const PROFILE_Q = `query($login: String!) {
  viewer { login }
  user(login: $login) { id login name avatarUrl url }
  rateLimit { remaining limit resetAt }
}`;

const REPO_FIELDS = `
  nodes {
    nameWithOwner name owner { login } isPrivate isFork isArchived pushedAt url
    primaryLanguage { name }
    defaultBranchRef { name }
  }
  pageInfo { hasNextPage endCursor }`;

const VIEWER_REPOS_Q = `query($cursor: String, $aff: [RepositoryAffiliation]) {
  viewer {
    repositories(first: 100, after: $cursor, ownerAffiliations: $aff, affiliations: $aff,
                 orderBy: { field: PUSHED_AT, direction: DESC }) { ${REPO_FIELDS} }
  }
  rateLimit { remaining limit resetAt }
}`;

const USER_REPOS_Q = `query($login: String!, $cursor: String) {
  user(login: $login) {
    repositories(first: 100, after: $cursor, ownerAffiliations: [OWNER],
                 orderBy: { field: PUSHED_AT, direction: DESC }) { ${REPO_FIELDS} }
  }
  rateLimit { remaining limit resetAt }
}`;

export async function listRepos({ login, scope = 'all', includeForks = false, config }) {
  const prof = await graphql(PROFILE_Q, { login });
  const user = prof.data?.user;
  if (!user) {
    throw new GitHubError(
      `No GitHub user called "${login}". Organisation URLs aren't supported; use your personal profile URL.`,
      404,
      'NOT_FOUND',
    );
  }
  const isViewer = (prof.data.viewer?.login || '').toLowerCase() === user.login.toLowerCase();
  const aff = scope === 'owned' ? ['OWNER'] : ['OWNER', 'COLLABORATOR', 'ORGANIZATION_MEMBER'];

  const nodes = [];
  let cursor = null;
  let rateLimit = prof.data.rateLimit;
  for (let page = 0; page < MAX_REPO_PAGES; page++) {
    const body = isViewer
      ? await graphql(VIEWER_REPOS_Q, { cursor, aff })
      : await graphql(USER_REPOS_Q, { login: user.login, cursor });
    rateLimit = body.data?.rateLimit || rateLimit;
    const conn = isViewer ? body.data?.viewer?.repositories : body.data?.user?.repositories;
    if (!conn) break;
    nodes.push(...conn.nodes.filter(Boolean));
    if (!conn.pageInfo?.hasNextPage) break;
    cursor = conn.pageInfo.endCursor;
  }

  const isExcluded = repoMatcher(config?.repos?.exclude || []);
  const includeArchived = config?.repos?.includeArchived !== false;
  const seen = new Set();
  const repos = [];
  for (const r of nodes) {
    if (seen.has(r.nameWithOwner)) continue;
    seen.add(r.nameWithOwner);
    if (r.isFork && !includeForks) continue;
    if (r.isArchived && !includeArchived) continue;
    const repo = {
      nameWithOwner: r.nameWithOwner,
      owner: r.owner?.login || r.nameWithOwner.split('/')[0],
      name: r.name,
      isPrivate: !!r.isPrivate,
      isFork: !!r.isFork,
      isArchived: !!r.isArchived,
      pushedAt: r.pushedAt || null,
      url: r.url,
      language: r.primaryLanguage?.name || null,
      empty: !r.defaultBranchRef,
    };
    repo.defaultExcluded = isExcluded(repo);
    repos.push(repo);
  }

  return {
    profile: { id: user.id, login: user.login, name: user.name, avatarUrl: user.avatarUrl, url: user.url },
    isViewer,
    privateAccess: isViewer,
    repos,
    rateLimit,
  };
}

// ── Commits ────────────────────────────────────────────────────────────────

const HISTORY_Q = `query($owner: String!, $name: String!, $authorId: ID!, $cursor: String,
                         $since: GitTimestamp, $first: Int!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef {
      target {
        ... on Commit {
          history(first: $first, after: $cursor, since: $since, author: { id: $authorId }) {
            pageInfo { hasNextPage endCursor }
            nodes {
              oid committedDate additions deletions message
              parents(first: 1) { totalCount }
              authors(first: 6) { nodes { name email user { login } } }
            }
          }
        }
      }
    }
  }
  rateLimit { remaining limit resetAt }
}`;

function nextLink(header) {
  if (!header) return null;
  for (const part of header.split(',')) {
    if (/rel="next"/.test(part)) {
      const m = part.match(/<([^>]+)>/);
      if (m) return m[1];
    }
  }
  return null;
}

// Lines in excluded files (lockfiles etc.) for one commit, via the REST API.
async function excludedLines(owner, name, oid, matchers, state) {
  if (state.restDisabled) return null;
  let url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/commits/${oid}`;
  let add = 0;
  let del = 0;
  for (let page = 0; url && page < 10; page++) {
    let res;
    try {
      res = await fetchImpl(url, { headers: ghHeaders({ Accept: 'application/vnd.github+json' }) });
    } catch {
      return null;
    }
    if (res.status === 403 || res.status === 429) {
      state.restDisabled = true; // rate-limited or no permission: stop trying this run
      return null;
    }
    if (!res.ok) return null;
    let json;
    try {
      json = await res.json();
    } catch {
      return null;
    }
    for (const f of json.files || []) {
      if (matchesAny(f.filename, matchers)) {
        add += f.additions || 0;
        del += f.deletions || 0;
      }
    }
    url = nextLink(res.headers?.get?.('link'));
  }
  return { add, del };
}

export async function fetchCommits({ owner, name, authorId, since = null, cursor = null, budgetMs = 40000, config }) {
  const started = Date.now();
  const matchers = compileFileMatchers(config?.counting?.excludedFiles || []);
  const threshold = Number(config?.counting?.inspectFilesAbove ?? 100);
  const state = { restDisabled: false };
  const commits = [];
  let first = START_PAGE_SIZE;
  let next = cursor || null;
  let rateLimit = null;
  let inspected = 0;

  for (;;) {
    let body;
    try {
      body = await graphql(HISTORY_Q, { owner, name, authorId, cursor: next, since: since || null, first });
    } catch (e) {
      // Big commits can make GitHub time out computing diffs; retry with a smaller page.
      if ((e.code === 'TIMEOUT' || e.code === 'UPSTREAM') && first > MIN_PAGE_SIZE) {
        first = Math.max(MIN_PAGE_SIZE, Math.floor(first / 2));
        continue;
      }
      throw e;
    }
    rateLimit = body.data?.rateLimit || rateLimit;
    const repo = body.data?.repository;
    if (!repo) throw new GitHubError(`Can't read ${owner}/${name}. It may be private and not covered by the token.`, 404, 'NOT_FOUND');
    const history = repo.defaultBranchRef?.target?.history;
    if (!history) return { commits, nextCursor: null, rateLimit, inspected };

    const toInspect = [];
    for (const n of history.nodes || []) {
      if (!n?.oid) continue;
      if ((n.parents?.totalCount || 0) > 1) continue; // merge commit: its diff is other people's (or already-counted) work
      const people = n.authors?.nodes || [];
      const tool = detectAI(
        {
          message: n.message || '',
          authorName: people[0]?.name || '',
          coAuthors: people.slice(1).map((a) => ({ name: a?.name, email: a?.email, login: a?.user?.login })),
        },
        config?.ai,
      );
      const add = n.additions || 0;
      const del = n.deletions || 0;
      const rec = [n.oid.slice(0, 12), n.committedDate, add, del, add, del, tool];
      commits.push(rec);
      if (matchers.length && threshold >= 0 && add + del >= Math.max(1, threshold)) toInspect.push({ rec, oid: n.oid });
    }

    await mapLimit(toInspect, FILE_INSPECT_CONCURRENCY, async ({ rec, oid }) => {
      const ex = await excludedLines(owner, name, oid, matchers, state);
      if (!ex) return;
      inspected++;
      rec[C.ADD] = Math.max(0, rec[C.RAW_ADD] - ex.add);
      rec[C.DEL] = Math.max(0, rec[C.RAW_DEL] - ex.del);
    });

    if (!history.pageInfo?.hasNextPage) return { commits, nextCursor: null, rateLimit, inspected };
    next = history.pageInfo.endCursor;
    if (Date.now() - started > budgetMs) return { commits, nextCursor: next, rateLimit, inspected };
  }
}
