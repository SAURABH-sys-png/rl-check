// Runs the GitHub client against a fake GitHub (no network, no token needed).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import config from '../tracker.config.js';
import { __setFetchForTests, fetchCommits, listRepos } from '../lib/github.js';

function res(status, body, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    json: async () => {
      if (typeof body === 'string') throw new Error('not json');
      return body;
    },
  };
}

function commitNode(oid, { add = 10, del = 2, message = 'work', parents = 1, coAuthors = [], date = '2024-05-01T10:00:00Z', author = 'Me' } = {}) {
  return {
    oid,
    committedDate: date,
    additions: add,
    deletions: del,
    message,
    parents: { totalCount: parents },
    authors: { nodes: [{ name: author, email: 'me@example.com', user: { login: 'me' } }, ...coAuthors] },
  };
}

let calls;
beforeEach(() => {
  process.env.GITHUB_TOKEN = 'test-token';
  calls = [];
});
afterEach(() => __setFetchForTests(null));

test('lists repos for the token owner, skipping forks', async () => {
  __setFetchForTests(async (url, opts) => {
    const { query, variables } = JSON.parse(opts.body);
    calls.push({ query, variables });
    assert.equal(opts.headers.Authorization, 'Bearer test-token');
    if (query.includes('viewer { login }')) {
      return res(200, { data: { viewer: { login: 'Me' }, user: { id: 'U_1', login: 'me', name: 'Me', avatarUrl: 'a', url: 'u' }, rateLimit: { remaining: 4999 } } });
    }
    return res(200, {
      data: {
        viewer: {
          repositories: {
            nodes: [
              { nameWithOwner: 'me/app', name: 'app', owner: { login: 'me' }, isPrivate: true, isFork: false, isArchived: false, pushedAt: '2024-05-01', url: 'x', primaryLanguage: { name: 'TypeScript' }, defaultBranchRef: { name: 'main' } },
              { nameWithOwner: 'me/fork', name: 'fork', owner: { login: 'me' }, isPrivate: false, isFork: true, isArchived: false, pushedAt: '2024-04-01', url: 'x', primaryLanguage: null, defaultBranchRef: { name: 'main' } },
              { nameWithOwner: 'me/empty', name: 'empty', owner: { login: 'me' }, isPrivate: false, isFork: false, isArchived: false, pushedAt: null, url: 'x', primaryLanguage: null, defaultBranchRef: null },
            ],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
        rateLimit: { remaining: 4998 },
      },
    });
  });
  const cfg = { ...config, repos: { ...config.repos, exclude: ['empty'] } };
  const out = await listRepos({ login: 'me', scope: 'all', includeForks: false, config: cfg });
  assert.equal(out.isViewer, true);
  assert.deepEqual(out.repos.map((r) => r.nameWithOwner), ['me/app', 'me/empty']);
  assert.equal(out.repos[0].isPrivate, true);
  assert.equal(out.repos[1].empty, true);
  assert.equal(out.repos[1].defaultExcluded, true);
  assert.deepEqual(calls[1].variables.aff, ['OWNER', 'COLLABORATOR', 'ORGANIZATION_MEMBER']);
});

test('unknown user gives a clear 404', async () => {
  __setFetchForTests(async () => res(200, { data: { viewer: { login: 'me' }, user: null }, errors: [{ type: 'NOT_FOUND', message: 'nope' }] }));
  await assert.rejects(listRepos({ login: 'ghost', config }), (e) => e.status === 404 && /No GitHub user/.test(e.message));
});

test('counts commits: skips merges, flags AI, strips lockfile lines, paginates', async () => {
  const pages = {
    null: { nodes: [
      commitNode('a'.repeat(40), { add: 12, del: 3 }),
      commitNode('b'.repeat(40), { add: 900, del: 100, message: 'deps' }), // big → inspected
      commitNode('c'.repeat(40), { add: 5000, del: 0, parents: 2, message: 'Merge branch' }), // merge → skipped
      commitNode('d'.repeat(40), { add: 40, del: 0, message: 'feat\n\nCo-Authored-By: Claude <noreply@anthropic.com>' }),
    ], pageInfo: { hasNextPage: true, endCursor: 'CUR1' } },
    CUR1: { nodes: [commitNode('e'.repeat(40), { add: 7, del: 1, date: '2023-01-01T00:00:00Z' })], pageInfo: { hasNextPage: false, endCursor: null } },
  };
  __setFetchForTests(async (url, opts) => {
    if (url.endsWith('/graphql')) {
      const { variables } = JSON.parse(opts.body);
      calls.push(variables);
      const history = pages[variables.cursor ?? 'null'];
      return res(200, { data: { repository: { defaultBranchRef: { target: { history } } }, rateLimit: { remaining: 4000 } } });
    }
    calls.push(url);
    assert.match(url, /\/repos\/me\/app\/commits\/b{40}$/);
    return res(200, { files: [
      { filename: 'package-lock.json', additions: 850, deletions: 90 },
      { filename: 'src/index.ts', additions: 50, deletions: 10 },
    ] });
  });

  const out = await fetchCommits({ owner: 'me', name: 'app', authorId: 'U_1', config });
  assert.equal(out.nextCursor, null);
  assert.equal(out.inspected, 1);
  assert.equal(out.commits.length, 4);
  const byPrefix = Object.fromEntries(out.commits.map((c) => [c[0][0], c]));
  assert.deepEqual(byPrefix.a.slice(2), [12, 3, 12, 3, '']);
  assert.deepEqual(byPrefix.b.slice(2), [50, 10, 900, 100, '']);
  assert.equal(byPrefix.d[6], 'Claude');
  assert.equal(byPrefix.c, undefined);
  assert.equal(byPrefix.a[0].length, 12);
  assert.equal(calls.filter((c) => typeof c === 'object').length, 2);
  assert.equal(calls[0].authorId, 'U_1');
});

test('retries with smaller pages when GitHub times out', async () => {
  let n = 0;
  __setFetchForTests(async (url, opts) => {
    const { variables } = JSON.parse(opts.body);
    calls.push(variables.first);
    if (n++ === 0) return res(502, '<html>Bad gateway</html>');
    return res(200, { data: { repository: { defaultBranchRef: { target: { history: { nodes: [commitNode('f'.repeat(40))], pageInfo: { hasNextPage: false } } } } } } });
  });
  const out = await fetchCommits({ owner: 'me', name: 'app', authorId: 'U_1', config });
  assert.deepEqual(calls, [50, 25]);
  assert.equal(out.commits.length, 1);
});

test('stops early and returns a cursor when the time budget runs out', async () => {
  __setFetchForTests(async () => res(200, { data: { repository: { defaultBranchRef: { target: { history: {
    nodes: [commitNode('1'.repeat(40))], pageInfo: { hasNextPage: true, endCursor: 'NEXT' },
  } } } } } }));
  const out = await fetchCommits({ owner: 'me', name: 'app', authorId: 'U_1', config, budgetMs: -1 });
  assert.equal(out.nextCursor, 'NEXT');
});

test('rate limits and bad tokens become clear errors', async () => {
  __setFetchForTests(async () => res(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) }));
  await assert.rejects(fetchCommits({ owner: 'me', name: 'app', authorId: 'U', config }), (e) => e.code === 'RATE_LIMITED' && e.status === 429);
  __setFetchForTests(async () => res(401, { message: 'Bad credentials' }));
  await assert.rejects(fetchCommits({ owner: 'me', name: 'app', authorId: 'U', config }), (e) => e.code === 'BAD_TOKEN');
  delete process.env.GITHUB_TOKEN;
  await assert.rejects(fetchCommits({ owner: 'me', name: 'app', authorId: 'U', config }), (e) => e.code === 'NO_TOKEN');
});

test('a repo the token cannot read gives a clear error', async () => {
  __setFetchForTests(async () => res(200, { data: { repository: null }, errors: [{ type: 'NOT_FOUND', message: 'x' }] }));
  await assert.rejects(fetchCommits({ owner: 'me', name: 'secret', authorId: 'U', config }), (e) => e.code === 'NOT_FOUND');
});
