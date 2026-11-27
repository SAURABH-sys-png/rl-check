import { listRepos } from '../../../lib/github.js';
import { badPassword, errorResponse, json, passwordOk } from '../../../lib/http.js';
import { parseGithubUser } from '../../../lib/parse.js';
import { configVersion, getConfig } from '../../../lib/server-config.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request) {
  if (!passwordOk(request)) return badPassword();
  const params = new URL(request.url).searchParams;
  const login = parseGithubUser(params.get('user') || '');
  if (!login) {
    return json({ error: 'Paste a GitHub profile URL like https://github.com/yourname', code: 'BAD_INPUT' }, 400);
  }
  try {
    const cfg = getConfig();
    const result = await listRepos({
      login,
      scope: params.get('scope') === 'owned' ? 'owned' : 'all',
      includeForks: params.get('forks') === '1',
      config: cfg,
    });
    return json({ ...result, configVersion: configVersion(cfg) });
  } catch (e) {
    return errorResponse(e);
  }
}
