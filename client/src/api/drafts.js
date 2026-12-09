import { sseClientId } from '../composables/useEvents.js';

const BASE_URL = import.meta.env.VITE_API_URL ?? '';

async function req(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (sseClientId && options.method && options.method !== 'GET') {
    headers['X-SSE-Client-Id'] = sseClientId;
  }
  const res = await fetch(`${BASE_URL}${path}`, { ...options, credentials: 'include', headers });

  if (res.status === 401) throw Object.assign(new Error('Unauthorized'), { status: 401 });
  if (!res.ok) {
    // 402 (allowance) and 409 (already running) carry a body worth showing.
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || `${res.status} ${res.statusText}`), {
      status: res.status,
      body,
    });
  }
  return res.status === 204 ? null : res.json();
}

/** The page size a draft walk asks for; the route's own cap (DRAFT_LIMIT_MAX). */
export const DRAFT_PAGE_SIZE = 50;

/**
 * One page of the workspace's drafts, newest first, `discarded` excluded
 * (KOL-172's contract, which is KOL-092's).
 *
 * `?limit=` is what opts into the envelope — `{ items, nextAfter }` instead of
 * a bare array — and `after` is the previous page's `nextAfter` verbatim, a
 * bare id (this route's sort is `_id` alone). A cursor the server did not issue
 * is a 400 rather than a silent first page, so a caller that pages until
 * `nextAfter` is null always stops.
 *
 * Always paged, because the alternative is worse than it looks: the unpaged
 * bare array is capped at the same 50 and says nothing about the rows beyond
 * it, so a workspace that has generated 51 times could not reach its oldest
 * draft — not to review it, not to finish a half-reviewed one, not to discard
 * it — and nothing on screen said a row was missing.
 *
 * A server from before the cursor answers the bare array however it is asked;
 * the client and the API deploy independently (Netlify and Railway), so a
 * browser on this build can be talking to an older API. A caller therefore
 * checks for an array first — see `DraftList.vue`.
 *
 * @param {{ limit?: number, after?: string|null }} opts
 * @returns {Promise<{ items: object[], nextAfter: string|null }|object[]>}
 */
export const listDrafts = ({ limit = DRAFT_PAGE_SIZE, after = null } = {}) => {
  const params = new URLSearchParams({ limit: String(limit) });
  if (after) params.set('after', after);
  return req(`/drafts?${params}`);
};

export const getDraft     = (id) => req(`/drafts/${id}`);
export const getAllowance = ()   => req('/drafts/quota');
export const discardDraft = (id) => req(`/drafts/${id}`, { method: 'DELETE' });

export const decideItem = (draftId, itemId, body) =>
  req(`/drafts/${draftId}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(body) });

export const retargetItem = (draftId, itemId, targetEntityId) =>
  req(`/drafts/${draftId}/items/${itemId}/retarget`, {
    method: 'POST', body: JSON.stringify({ targetEntityId }),
  });

export const acceptClean = (draftId) =>
  req(`/drafts/${draftId}/decide-clean`, { method: 'POST' });

export const applyDraft = (draftId) =>
  req(`/drafts/${draftId}/apply`, { method: 'POST' });

/**
 * Turn a docker-compose file's text into a draft. No model is involved, so
 * this is a plain request rather than a stream: the draft comes back complete
 * and 'ready' for review. A YAML error is a 400 whose message names the line.
 */
export const createComposeDraft = ({ text, filename }) =>
  req('/drafts/compose', { method: 'POST', body: JSON.stringify({ text, filename }) });

/**
 * The same, for an OpenAPI 3.x or Swagger 2.0 document as JSON or YAML:
 * `info.title` becomes a Service, each tag an API, and each server host that is
 * not the service's own an External Dependency. A document that is neither
 * version is a 400 naming what it found instead.
 */
export const createOpenApiDraft = ({ text, filename }) =>
  req('/drafts/openapi', { method: 'POST', body: JSON.stringify({ text, filename }) });

/**
 * The same, for a `---` stream of Kubernetes manifests: each Deployment,
 * StatefulSet or DaemonSet becomes a Service (or a Data Store, by its image),
 * each Service port an API exposed by the workload it selects, each
 * PersistentVolumeClaim a Data Store, and each env URL a Calls or an External
 * Dependency. A kind the producer has no reading for is a drop reason on an
 * otherwise ready draft, not a refusal.
 */
export const createKubernetesDraft = ({ text, filename }) =>
  req('/drafts/kubernetes', { method: 'POST', body: JSON.stringify({ text, filename }) });

/**
 * The same, for a SQL schema dump — `pg_dump --schema-only`, `mysqldump
 * --no-data`, a concatenated migration directory: each `CREATE TABLE` becomes a
 * Data Store with its columns as attribute blocks, and each foreign key a
 * Depends on link. A statement the producer cannot read is a drop reason on an
 * otherwise ready draft; a file with no readable `CREATE TABLE` is a 400.
 */
export const createSqlDraft = ({ text, filename }) =>
  req('/drafts/sql', { method: 'POST', body: JSON.stringify({ text, filename }) });

/**
 * The same, for one dependency manifest — a `package.json`, a `pyproject.toml`,
 * a `go.mod` or a `Cargo.toml`: the module it declares becomes a Service and
 * each DIRECT RUNTIME dependency an External Dependency joined by a Depends on
 * link. A dev, test, extra or transitive dependency is a drop reason on an
 * otherwise ready draft; a file that is none of the four formats is a 400, and
 * one that does not parse is a 400 naming the line.
 */
export const createManifestDraft = ({ text, filename }) =>
  req('/drafts/manifest', { method: 'POST', body: JSON.stringify({ text, filename }) });

/**
 * Start a generation, yielding progress events:
 *   { type: 'created', draftId }
 *   { type: 'stage',   stage, chunk?, of? }
 *   { type: 'done',    draftId, counts, route, budget }
 *   { type: 'error',   message }
 *
 * Validation and allowance failures arrive as ordinary HTTP errors BEFORE the
 * stream opens, so they throw rather than appearing as an error event — the
 * caller only has to handle SSE errors for genuine mid-run failures.
 *
 * Abandoning this generator does not cancel the run: the server finishes and
 * saves it, because the provider has already been paid for those tokens.
 */
export async function* streamDraft({ text, provider, roleStyle }) {
  const res = await fetch(`${BASE_URL}/drafts`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, provider, roleStyle }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(new Error(body.error || `${res.status} ${res.statusText}`), {
      status: res.status,
      body,
    });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        try { yield JSON.parse(line.slice(6)); } catch { /* malformed chunk */ }
      }
    }
  }
}
