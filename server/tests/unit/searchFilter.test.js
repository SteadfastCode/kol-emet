/**
 * Unit tests for src/lib/searchFilter.js — the caller-supplied search term.
 *
 * Three routes compile a caller's string into a regex and match it against
 * every entity in a workspace (`GET /entities`, the MCP `search_entities` tool,
 * and the chat assistant's copy of it). Two properties have to hold for every
 * one of them, and both are cheap to pin here rather than once per route:
 *
 *   Punctuation is data, not syntax. `C++ (v2)` has to find the entity whose
 *   title is `C++ (v2)` — before this lib it threw a SyntaxError, which the
 *   route answered as a 500 and the model read as a tool error — and `.` has to
 *   find a literal full stop rather than matching every document in the
 *   workspace.
 *
 *   A value that is not a string is not a filter. Express 4's extended query
 *   parser hands `?category[$ne]=Characters` to a route as an object and
 *   `?q=a&q=b` as an array, and Mongoose casts whatever it is handed; so
 *   `searchTerm` is where an operator object stops being a query the caller
 *   wrote. `tests/http/entitySearch.test.js` asserts the same thing over real
 *   HTTP, where the parser is the real one rather than a hand-built object.
 *
 * `boundedInteger` is the same typing rule for `?limit=` (KOL-067), and the
 * group at the bottom is where its arithmetic lives: the HTTP suite can see
 * that `?limit=0` returned the whole list, but not that the cap is 200 rather
 * than a number that happens to exceed the fixture.
 *
 * `enumFilter` is the same rule for a filter over a closed set (KOL-195) — it
 * moved here from routes/changelog.js when `GET /open-questions` needed it for
 * `?status=`. What its group pins that an HTTP suite cannot is that the answer
 * is the *allowed list's own member*: a value that merely resembles one — a
 * different case, a prefix, an inherited property name — is no filter.
 *
 * Falsification: drop the `escapeRegex` call in `keywordFilter` and the literal
 * matching group fails; drop the `typeof raw !== 'string'` guard and the typing
 * group fails; drop the `MAX_TERM_LENGTH` slice and the cap test fails; return
 * `value` instead of `Math.min(value, max)` and the clamp test fails; drop
 * `enumFilter`'s `typeof` guard and its operator-object case throws on `.trim`,
 * and return `raw` instead of the `allowed.includes` answer and every "not one
 * of them" case passes the caller's value straight through.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { escapeRegex, searchTerm, keywordFilter, enumFilter, boundedInteger, idCursor, MAX_TERM_LENGTH } from '../../src/lib/searchFilter.js';

/** The title regex out of a filter, which is what the term compiled to. */
function titleRegex(term) {
  const re = keywordFilter(term).$or[0].title;
  assert.ok(re instanceof RegExp, 'the title clause should be a compiled regex');
  return re;
}

describe('escapeRegex', () => {
  test('escapes every character the regex engine reads as syntax', () => {
    // The class routes/bridge.js escapes with, one character per assertion so a
    // dropped member names itself.
    for (const char of ['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\']) {
      assert.equal(escapeRegex(char), `\\${char}`, `${char} should have been escaped`);
    }
  });

  test('leaves ordinary text alone', () => {
    assert.equal(escapeRegex('Iron Gate 7'), 'Iron Gate 7');
  });

  test('produces a pattern that matches the original string literally', () => {
    const raw = 'C++ (v2)';
    const re = new RegExp(escapeRegex(raw));
    assert.ok(re.test(raw), 'the escaped pattern should match the string it came from');
  });
});

describe('searchTerm', () => {
  test('returns a trimmed string', () => {
    assert.equal(searchTerm('  Iron Gate  '), 'Iron Gate');
  });

  test('returns null for anything that is not a non-empty string', () => {
    // `?category[$ne]=Characters` and `?q=a&q=b` as the query parser delivers
    // them, plus the rest of what a JSON tool call can carry.
    assert.equal(searchTerm({ $ne: 'Characters' }), null);
    assert.equal(searchTerm({ $regex: '.*' }), null);
    assert.equal(searchTerm(['a', 'b']), null);
    assert.equal(searchTerm(''), null);
    assert.equal(searchTerm('   '), null);
    assert.equal(searchTerm(undefined), null);
    assert.equal(searchTerm(null), null);
    assert.equal(searchTerm(7), null);
    assert.equal(searchTerm(true), null);
  });

  test('caps a long term at MAX_TERM_LENGTH', () => {
    const capped = searchTerm('a'.repeat(500));
    assert.equal(capped.length, MAX_TERM_LENGTH);
    assert.equal(MAX_TERM_LENGTH, 200);
  });

  test('a term is still trimmed after the cap', () => {
    const capped = searchTerm(`${'a'.repeat(MAX_TERM_LENGTH - 1)}   tail`);
    assert.equal(capped, 'a'.repeat(MAX_TERM_LENGTH - 1), 'no whitespace tail should survive the cut');
  });
});

describe('enumFilter', () => {
  const STATUSES = ['open', 'resolved'];

  test('reads a value that is one of the allowed ones', () => {
    assert.equal(enumFilter('open', STATUSES), 'open');
    assert.equal(enumFilter('resolved', STATUSES), 'resolved');
    assert.equal(enumFilter('  resolved  ', STATUSES), 'resolved', 'surrounding whitespace is not part of the value');
  });

  test('a string that is not one of them is no filter', () => {
    // Exact, on purpose: the filter is compared against stored values, and a
    // value that only resembles a status would select nothing.
    for (const raw of ['nonsense', 'OPEN', 'Open', 'ope', 'open,resolved', 'open resolved', '', '   ']) {
      assert.equal(enumFilter(raw, STATUSES), null, `${JSON.stringify(raw)} should be no filter`);
    }
  });

  test('a non-string is no filter — the operator object and the repeated parameter', () => {
    // `?status[$ne]=resolved`, `?status[$regex]=^o`, `?status[$exists]=false`
    // and `?status=open&status=resolved` as the extended query parser delivers
    // them. Each of these reaching a Mongo filter is a query the caller wrote.
    const shapes = [
      { $ne: 'resolved' },
      { $regex: '^o' },
      { $exists: 'false' },
      { $in: ['open'] },
      ['open', 'resolved'],
      ['open'],
      undefined,
      null,
      7,
      true,
      {},
    ];
    for (const raw of shapes) {
      assert.equal(enumFilter(raw, STATUSES), null, `${JSON.stringify(raw) ?? String(raw)} should be no filter`);
    }
  });

  test('a name the array inherits is not a member of it', () => {
    // `allowed.includes`, not `raw in allowed`: `length` and `constructor` are
    // properties of every array and statuses of none.
    for (const raw of ['length', 'constructor', '__proto__', '0', '1']) {
      assert.equal(enumFilter(raw, STATUSES), null, `${JSON.stringify(raw)} should be no filter`);
    }
  });

  test('the allowed list is the whole contract, so a value it gains is read without a second edit', () => {
    assert.equal(enumFilter('parked', STATUSES), null);
    assert.equal(enumFilter('parked', [...STATUSES, 'parked']), 'parked');
    assert.equal(enumFilter('open', []), null, 'nothing is allowed by an empty list');
  });
});

describe('keywordFilter', () => {
  test('searches title, summary and block markdown with one case-insensitive regex', () => {
    const filter = keywordFilter('gate');

    assert.deepEqual(Object.keys(filter), ['$or']);
    assert.equal(filter.$or.length, 3);
    const [title, summary, blocks] = filter.$or;
    assert.ok(title.title instanceof RegExp);
    assert.ok(summary.summary instanceof RegExp);
    assert.deepEqual(Object.keys(blocks), ['blocks']);
    assert.ok(blocks.blocks.$elemMatch['data.markdown'] instanceof RegExp);
    for (const re of [title.title, summary.summary, blocks.blocks.$elemMatch['data.markdown']]) {
      assert.equal(re.flags, 'i', 'search is case-insensitive');
      assert.equal(re.source, title.title.source, 'all three clauses share one pattern');
    }
  });

  test('punctuation matches literally', () => {
    const re = titleRegex('C++ (v2)');

    assert.ok(re.test('C++ (v2)'), 'the entity that actually holds the term must match');
    assert.ok(re.test('the c++ (v2) runtime'), 'and it is still a case-insensitive substring search');
    assert.ok(!re.test('C (v2)'), 'the + must not be read as a quantifier');
  });

  test('a lone dot does not match everything', () => {
    const re = titleRegex('.');

    assert.ok(re.test('Act 1. The Gate'), 'a literal full stop matches');
    assert.ok(!re.test('Iron Gate'), 'a title with no full stop must not match');
  });

  test('a catastrophic pattern is a literal search, not a backtracking one', () => {
    // Unescaped, `(a+)+$` against a long non-matching string is the event loop
    // gone. Escaped, there are no quantifiers left to nest.
    const re = titleRegex('(a+)+$');

    assert.ok(re.test('matches (a+)+$ exactly'), 'the term can still be searched for literally');
    assert.ok(!re.test(`${'a'.repeat(40)}!`), 'and it matches nothing it does not literally occur in');
  });

  test('compiles rather than throwing for every shape of punctuation', () => {
    for (const term of ['(', '[', '\\', '*', '?', '+', '{2,}', 'a)b', '[z-a]']) {
      assert.doesNotThrow(() => keywordFilter(term), `keywordFilter(${JSON.stringify(term)}) threw`);
    }
  });
});

describe('boundedInteger', () => {
  const BOUNDS = { min: 1, max: 200 };

  test('reads a page size a caller typed', () => {
    assert.equal(boundedInteger('1', BOUNDS), 1);
    assert.equal(boundedInteger('200', BOUNDS), 200);
    assert.equal(boundedInteger(' 25 ', BOUNDS), 25, 'surrounding whitespace is not part of the number');
    assert.equal(boundedInteger('+25', BOUNDS), 25);
  });

  test('clamps above the maximum rather than refusing', () => {
    // A caller asking for more rows than the route serves gets the most it
    // serves — that is what a page size is for.
    assert.equal(boundedInteger('201', BOUNDS), 200);
    assert.equal(boundedInteger('9999', BOUNDS), 200);
    assert.equal(boundedInteger('999999999999999999999', BOUNDS), 200, 'past Number.MAX_SAFE_INTEGER too');
  });

  test('below the minimum is no page size at all', () => {
    // `.limit(0)` means *no limit* to MongoDB, so a 0 passed through would be
    // read as a page of everything — the opposite of what was asked for.
    for (const raw of ['0', '-1', '-200']) {
      assert.equal(boundedInteger(raw, BOUNDS), null, `${JSON.stringify(raw)} should be no page size`);
    }
  });

  test('anything that is not plainly an integer is no page size', () => {
    for (const raw of ['', '   ', 'abc', '1.5', '2e3', '0x10', '1,2', '1 2', 'Infinity', 'NaN']) {
      assert.equal(boundedInteger(raw, BOUNDS), null, `${JSON.stringify(raw)} should be no page size`);
    }
  });

  test('a non-string is no page size — the operator object and the repeated parameter', () => {
    // `?limit[$gt]=1` and `?limit=1&limit=2` out of the extended query parser.
    // `Number({})` and `Number(['1','2'])` are both NaN, which would reach
    // `.limit()` and throw inside the route's try as a 500.
    for (const raw of [undefined, null, { $gt: 1 }, ['1', '2'], ['1'], 25, true, {}]) {
      assert.equal(boundedInteger(raw, BOUNDS), null, `${JSON.stringify(raw) ?? String(raw)} should be no page size`);
    }
  });
});

describe('idCursor', () => {
  const ID = '6ad932fb4ba13c8505ac7d9d';

  test('reads the id a page handed out', () => {
    assert.deepEqual(idCursor(ID), { after: ID });
  });

  test('no cursor at all, and the empty one a client built around a value it lacks', () => {
    assert.deepEqual(idCursor(undefined), { after: null });
    assert.deepEqual(idCursor(''), { after: null });
  });

  test('a value that is not an id this route issued is refused, not ignored', () => {
    // Ignoring it would answer page 1 to a request for page 2, and a client
    // that pages until nextAfter is null would then never stop.
    for (const raw of ['nonsense', 'not-an-id', `${ID}x`, ID.slice(0, 23), 'abcdefghijkl', ' ', `  ${ID}  `]) {
      assert.ok(idCursor(raw).error, `${JSON.stringify(raw)} should be refused`);
    }
  });

  test('a non-string is refused too — the operator object and the repeated parameter', () => {
    // The extended query parser hands `?after[$gt]=…` over as an object and
    // `?after=a&after=b` as an array; neither is a position in a sort.
    for (const raw of [null, { $gt: ID }, { _id: ID }, [ID, ID], [ID], 25, true, {}]) {
      assert.ok(idCursor(raw).error, `${JSON.stringify(raw) ?? String(raw)} should be refused`);
    }
  });

  test('the refusal names the parameter, since it is what the route answers 400 with', () => {
    assert.match(idCursor('nonsense').error, /after/);
  });
});
