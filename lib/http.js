// Server-only helpers for the API routes.
import { createHash, timingSafeEqual } from 'node:crypto';
import { GitHubError } from './github.js';

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

// If DASHBOARD_PASSWORD is set, every data request must send it.
export function passwordOk(request) {
  const expected = process.env.DASHBOARD_PASSWORD || '';
  if (!expected) return true;
  let given = request.headers.get('x-dashboard-password') || '';
  try {
    given = decodeURIComponent(given);
  } catch {
    /* keep raw */
  }
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function badPassword() {
  return json({ error: 'Wrong or missing dashboard password.', code: 'BAD_PASSWORD' }, 401);
}

export function errorResponse(e) {
  if (e instanceof GitHubError) return json({ error: e.message, code: e.code }, e.status);
  console.error(e);
  return json({ error: `Unexpected server error: ${e?.message || e}`, code: 'INTERNAL' }, 500);
}
