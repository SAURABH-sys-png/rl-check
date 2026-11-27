import { fetchCommits } from '../../../lib/github.js';
import { badPassword, errorResponse, json, passwordOk } from '../../../lib/http.js';
import { getConfig } from '../../../lib/server-config.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
// Each call stops after ~40s and hands back a cursor; the browser calls again.
export const maxDuration = 60;

const REPO_RX = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export async function GET(request) {
  if (!passwordOk(request)) return badPassword();
  const params = new URL(request.url).searchParams;
  const repo = params.get('repo') || '';
  const authorId = params.get('authorId') || '';
  const since = params.get('since') || null;
  const cursor = params.get('cursor') || null;

  if (!REPO_RX.test(repo)) return json({ error: 'Bad repo name.', code: 'BAD_INPUT' }, 400);
  if (!authorId || authorId.length > 100) return json({ error: 'Missing author id.', code: 'BAD_INPUT' }, 400);
  if (since && Number.isNaN(Date.parse(since))) return json({ error: 'Bad "since" date.', code: 'BAD_INPUT' }, 400);
  if (cursor && cursor.length > 300) return json({ error: 'Bad cursor.', code: 'BAD_INPUT' }, 400);

  const [owner, name] = repo.split('/');
  try {
    const result = await fetchCommits({ owner, name, authorId, since, cursor, budgetMs: 40000, config: getConfig() });
    return json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
