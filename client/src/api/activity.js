const BASE_URL = import.meta.env.VITE_API_URL ?? '';

/**
 * `GET /activity` from the browser (KOL-163) — the workspace's change trail.
 *
 * Shaped like api/openQuestions.js: `credentials: 'include'`, a 401 raised as
 * its own error, and the refusal body riding along on `.body` so a caller shows
 * the server's sentence rather than "500". No `X-SSE-Client-Id` header, because
 * nothing here is a write: this module is one GET.
 *
 * The route always answers a page — `{ items, nextAfter, horizonDays }` — so
 * there is no unpaged variant to offer, unlike `getEntities` beside
 * `getEntityPage`. `after` is the previous page's `nextAfter` verbatim; a cursor
 * the server did not issue is a 400 rather than a silent first page.
 */
async function req(path) {
  const res = await fetch(`${BASE_URL}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
  });
  if (res.status === 401) throw Object.assign(new Error('Unauthorized'), { status: 401 });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw Object.assign(
      new Error(body?.error ?? `${res.status} ${res.statusText}`),
      { status: res.status, body },
    );
  }
  return res.json();
}

/** The page the feed asks for. The server's default is the same number. */
export const ACTIVITY_PAGE_SIZE = 50;

/**
 * How far back the trail can reach, for a panel to state rather than leave to
 * be discovered: an entry older than the horizon is gone, not hidden. The
 * server states it on every page as `horizonDays` and that answer wins — this
 * is the value to show before the first page lands, and what to fall back on
 * if a deployment's response does not carry it.
 *
 * Since KOL-019 the server's answer is the **workspace's** retention, and it
 * may be `null`: that workspace keeps its whole history and nothing expires.
 * This default is the product default (30 days) for the moment before the
 * first page lands, not a claim about the workspace being opened.
 */
export const ACTIVITY_HORIZON_DAYS = 30;

/**
 * One page of the workspace's change trail, newest first.
 *
 * @param {{ limit?: number, after?: string|null, actorType?: string|null,
 *           changeType?: string|null }} opts `after` is the previous page's
 *   `nextAfter`; the two filters are dropped when null, and a value the server's
 *   enum does not have is no filter there rather than a refusal.
 * @returns {Promise<{ items: object[], nextAfter: string|null,
 *   horizonDays: number|null }>} `horizonDays` null = this workspace keeps its
 *   whole history (KOL-019).
 */
export const getActivity = ({
  limit = ACTIVITY_PAGE_SIZE,
  after = null,
  actorType = null,
  changeType = null,
} = {}) => {
  const params = new URLSearchParams({ limit: String(limit) });
  if (after) params.set('after', after);
  if (actorType) params.set('actorType', actorType);
  if (changeType) params.set('changeType', changeType);
  return req(`/activity?${params}`);
};
