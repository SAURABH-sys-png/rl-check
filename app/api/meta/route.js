import { json } from '../../../lib/http.js';
import { configVersion, getConfig } from '../../../lib/server-config.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

// Public: only says how the dashboard is set up, never returns GitHub data.
export async function GET() {
  const cfg = getConfig();
  return json({
    tokenConfigured: !!(process.env.GITHUB_TOKEN || '').trim(),
    passwordRequired: !!process.env.DASHBOARD_PASSWORD,
    defaultUser: (process.env.DEFAULT_GITHUB_USER || '').trim(),
    defaults: cfg.defaults,
    inspectFilesAbove: cfg.counting?.inspectFilesAbove ?? 100,
    configVersion: configVersion(cfg),
  });
}
