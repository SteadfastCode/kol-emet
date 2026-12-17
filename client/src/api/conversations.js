const BASE_URL = import.meta.env.VITE_API_URL ?? '';

async function req(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    credentials: 'include',
    headers,
  });
  if (res.status === 401) throw Object.assign(new Error('Unauthorized'), { status: 401 });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.status === 204 ? null : res.json();
}

/** The page size a conversation walk asks for; the route's own cap (CONVERSATION_LIMIT_MAX). */
export const CONVERSATION_PAGE_SIZE = 200;

/**
 * One page of the caller's saved chats in the acting workspace, newest
 * *updated* first (KOL-185's contract, which is KOL-092's and KOL-172's).
 *
 * `?limit=` is what opts into the envelope — `{ items, nextAfter }` instead of
 * a bare array — and `after` is the previous page's `nextAfter` verbatim, sent
 * back as the two fields it is made of. This route's cursor is compound because
 * its sort is `updatedAt` and `updatedAt` is not unique; `_id` is the tie-break.
 * A cursor the server did not issue is a 400 rather than a silent first page, so
 * a caller that pages until `nextAfter` is null always stops.
 *
 * Always paged, because a saved chat is created by every conversation the
 * assistant holds and nothing ages one out: the unpaged bare array is every
 * chat the account has ever saved, in one response, for the life of the account.
 *
 * A server from before the cursor answers the bare array however it is asked;
 * the client and the API deploy independently (Netlify and Railway), so a
 * browser on this build can be talking to an older API. A caller therefore
 * checks for an array first — see `ChatPanel.vue`.
 *
 * @param {{ limit?: number, after?: { updatedAt: string, _id: string }|null }} opts
 * @returns {Promise<{ items: object[], nextAfter: { updatedAt: string, _id: string }|null }|object[]>}
 */
export const listConversations = ({ limit = CONVERSATION_PAGE_SIZE, after = null } = {}) => {
  const params = new URLSearchParams({ limit: String(limit) });
  if (after) {
    params.set('after[updatedAt]', after.updatedAt);
    params.set('after[_id]', after._id);
  }
  return req(`/conversations?${params}`);
};

export const createConversation  = (data)     => req('/conversations', { method: 'POST', body: JSON.stringify(data) });
export const getConversation     = (id)       => req(`/conversations/${id}`);
export const renameConversation  = (id, title) => req(`/conversations/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) });
export const deleteConversation  = (id)       => req(`/conversations/${id}`, { method: 'DELETE' });
export const generateTitle       = (id)       => req(`/conversations/${id}/title`, { method: 'POST' });
