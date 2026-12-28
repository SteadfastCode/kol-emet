/**
 * What the entity requests put on the wire. fetch is stubbed; the module is the real one.
 *
 * The search request is the point (KOL-082). `searchEntities` sent no `?limit=`, which on this
 * route means *no limit at all* — so a typed letter, which matches nearly every entity in a
 * workspace, asked the API to serialize that workspace's entire row set into one response, on the
 * single event loop every tenant shares, once per debounced word. KOL-067 removed exactly that read
 * from the initial load; the search box put it back. A query string is the whole fix, and a query
 * string is a thing no component test can see, so it is pinned here.
 *
 * Falsification: drop `limit` from the params and the first case fails; raise the default above the
 * route's `LIST_LIMIT_MAX` and the second one does; swap `URLSearchParams` for string
 * concatenation of a raw term and the punctuation case sends a `+` the server reads as a space.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEntityPage, searchEntities, SEARCH_RESULT_LIMIT, ENTITY_SORTS, ENTITY_SORT_DEFAULT } from './entities.js';

/** The envelope `?limit=` opts into, as the route answers it. */
const ENVELOPE = { items: [{ _id: 'e1', title: 'Boiler Room' }], nextAfter: null, total: 1 };

let requested;

beforeEach(() => {
  requested = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    requested.push(`${init.method ?? 'GET'} ${url}`);
    return { ok: true, status: 200, json: async () => ENVELOPE };
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The query parameters of the one request that was made. */
const sentParams = () => {
  expect(requested).toHaveLength(1);
  const [, url] = requested[0].split(' ');
  return new URL(url, 'http://localhost').searchParams;
};

describe('searchEntities', () => {
  it('asks for the keyword with a bounded number of matches, never an unbounded read', async () => {
    await searchEntities('toolchain');

    const params = sentParams();
    expect(params.get('q')).toBe('toolchain');
    // The whole defect: absent, this parameter means *no limit* server-side.
    expect(params.get('limit')).toBe(String(SEARCH_RESULT_LIMIT));
  });

  it('asks for no more than the route will serve', () => {
    // `LIST_LIMIT_MAX` in server/src/routes/entities.js. Above it the server clamps rather than
    // refusing, so a larger number here would not break — it would just quietly stop being the
    // number this client thinks it asked for.
    expect(SEARCH_RESULT_LIMIT).toBe(200);
  });

  it('sends a term with regex and query punctuation in it as the term it is', async () => {
    await searchEntities('C++ (v2)');

    // Not `C  (v2)`: a bare `+` in a query string is a space to the server's parser, and this term
    // is three characters of punctuation the route escapes rather than compiles.
    expect(sentParams().get('q')).toBe('C++ (v2)');
  });

  it('answers the envelope the limit opted into', async () => {
    expect(await searchEntities('toolchain')).toEqual(ENVELOPE);
  });

  it('takes an explicit limit, for a caller that wants fewer', async () => {
    await searchEntities('toolchain', { limit: 20 });

    expect(sentParams().get('limit')).toBe('20');
  });
});

describe('getEntityPage', () => {
  it('sends the cursor back as the two fields it is made of', async () => {
    await getEntityPage({ limit: 50, after: { title: 'Boiler Room', _id: 'e1' } });

    const params = sentParams();
    expect(params.get('limit')).toBe('50');
    expect(params.get('after[title]')).toBe('Boiler Room');
    expect(params.get('after[_id]')).toBe('e1');
  });

  it('asks for the alphabetical order when the caller names none', async () => {
    await getEntityPage({});

    expect(sentParams().get('sort')).toBe(ENTITY_SORT_DEFAULT);
    expect(ENTITY_SORT_DEFAULT).toBe('title');
  });

  it('names the order it was asked for, and sends that sort\'s cursor back as its own fields', async () => {
    // The whole point of KOL-198: a cursor's shape follows its sort, and this function sends the
    // server's `nextAfter` back field by field rather than from a shape it has hard-coded — a
    // mismatched cursor is a 400 at the route, not a quiet first page.
    await getEntityPage({ limit: 50, sort: 'updated', after: { updatedAt: '2026-01-01T00:00:03.000Z', _id: 'e1' } });

    const params = sentParams();
    expect(params.get('sort')).toBe('updated');
    expect(params.get('after[updatedAt]')).toBe('2026-01-01T00:00:03.000Z');
    expect(params.get('after[_id]')).toBe('e1');
    expect(params.get('after[title]')).toBeNull();
  });

  it('offers exactly the orders the route serves', () => {
    // `ENTITY_SORTS` in server/src/routes/entities.js. A name this list has and the route does not
    // is answered with the alphabetical default there, so the control would claim an order the
    // list is not in.
    expect(ENTITY_SORTS).toEqual(['title', 'updated']);
    expect(ENTITY_SORTS).toContain(ENTITY_SORT_DEFAULT);
  });
});
