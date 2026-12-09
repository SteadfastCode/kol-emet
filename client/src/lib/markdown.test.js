/**
 * The render both `v-html` surfaces go through (KOL-176).
 *
 * `marked` has had no `sanitize` option since v5: it passes raw HTML through
 * verbatim by design, and both surfaces handed its output straight to the DOM.
 * A text block is written by the generator from a pasted document, by an
 * import, and by *other members of the workspace* — invites shipped with
 * KOL-124 — and auth is a session cookie, so a block written by an editor ran
 * in the owner's session the moment the owner read the entity.
 *
 * Two halves are pinned here: that the dangerous shapes are gone, and that
 * everything the wiki renders today still renders. The second half is the one
 * a sanitizer breaks silently — a note that renders short leaves no other
 * trace — so it is tested tag by tag rather than by one happy-path snapshot.
 *
 * Falsification: return `marked.parse(text)` without the sanitize pass and
 * every "dropped" case fails; tighten the allowlist (drop `span`, `align`,
 * `input`, the `data-wiki-*` attributes) and the "still renders" cases fail.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderMarkdown, escapeHtml, ALLOWED_TAGS, ALLOWED_ATTR } from './markdown.js';

beforeEach(() => {
  localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
});

describe('renderMarkdown — what it drops', () => {
  it('drops a script block and keeps the prose around it', () => {
    const html = renderMarkdown('Before.\n\n<script>alert(document.cookie)</script>\n\nAfter.');

    expect(html).not.toContain('<script');
    // Not just the tag: the script's own source must not survive as text
    // either, or the next renderer to touch it re-arms it.
    expect(html).not.toContain('alert(document.cookie)');
    expect(html).toContain('Before.');
    expect(html).toContain('After.');
  });

  it('drops an onerror handler and keeps the image it was hiding on', () => {
    const html = renderMarkdown('<img src="x" onerror="alert(1)" alt="a horse">');

    expect(html).not.toContain('onerror');
    expect(html).not.toContain('alert(1)');
    expect(html).toContain('<img');
    expect(html).toContain('alt="a horse"');
  });

  it('drops every on* handler, whatever the tag or the case', () => {
    const html = renderMarkdown('<span ONMOUSEOVER="steal()" onclick="x()" class="wiki-link">hover me</span>');

    expect(html.toLowerCase()).not.toContain('onmouseover');
    expect(html.toLowerCase()).not.toContain('onclick');
    expect(html).toContain('hover me');
  });

  it('renders a javascript: link inert, keeping its text', () => {
    const html = renderMarkdown('[click me](javascript:alert(1))');

    expect(html).not.toContain('javascript:');
    expect(html).toContain('click me');
  });

  it('renders a data: URL inert on both a link and an image', () => {
    const link = renderMarkdown('[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)');
    const img = renderMarkdown('<img src="data:text/html,<script>alert(1)</script>">');

    expect(link).not.toContain('data:text/html');
    expect(img).not.toContain('data:text/html');
    expect(img).not.toContain('<script');
  });

  it('drops the tags that have no place in a note', () => {
    const html = renderMarkdown([
      '<iframe src="https://evil.example/"></iframe>',
      '<object data="x.swf"></object>',
      '<embed src="x.swf">',
      '<form action="https://evil.example/"><input name="password"></form>',
      '<style>body { display: none }</style>',
      'The paragraph.',
    ].join('\n\n'));

    for (const tag of ['<iframe', '<object', '<embed', '<form', '<style']) {
      expect(html).not.toContain(tag);
    }
    expect(html).not.toContain('display: none');
    expect(html).toContain('The paragraph.');
  });

  it('drops a style attribute, so injected markup cannot cover the page', () => {
    const html = renderMarkdown('<span style="position:fixed;inset:0;background:#000">nothing to see</span>');

    expect(html).not.toContain('style=');
    expect(html).toContain('nothing to see');
  });

  it('drops id and name, which are how injected markup clobbers the DOM', () => {
    const html = renderMarkdown('<span id="forms" name="body">clobber</span>');

    expect(html).not.toContain('id=');
    expect(html).not.toContain('name=');
  });

  it('drops a data-* attribute it was not asked to keep', () => {
    // The two the wiki reads are listed one by one; "any data-*" would not be
    // an allowlist, and DOMPurify allows the whole family unless told not to.
    const html = renderMarkdown('<span data-wiki-id="abc" data-anything="else">x</span>');

    expect(html).toContain('data-wiki-id="abc"');
    expect(html).not.toContain('data-anything');
  });

  it('is an allowlist: it keeps nothing the list does not name', () => {
    expect(ALLOWED_TAGS).not.toContain('script');
    expect(ALLOWED_TAGS).not.toContain('style');
    expect(ALLOWED_TAGS).not.toContain('iframe');
    expect(ALLOWED_ATTR).not.toContain('style');
    expect(ALLOWED_ATTR.some(a => a.startsWith('on'))).toBe(false);
  });
});

describe('renderMarkdown — what it keeps', () => {
  it('still renders headings, emphasis, blockquotes and rules', () => {
    const html = renderMarkdown([
      '# A title',
      '## A subtitle',
      '',
      '**bold** and *italic* and ~~struck~~ and `inline code`',
      '',
      '> a quotation',
      '',
      '---',
    ].join('\n'));

    expect(html).toContain('<h1>A title</h1>');
    expect(html).toContain('<h2>A subtitle</h2>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>italic</em>');
    expect(html).toContain('<del>struck</del>');
    expect(html).toContain('<code>inline code</code>');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<hr>');
  });

  it('still renders bulleted, numbered and task lists', () => {
    const html = renderMarkdown([
      '- one',
      '- two',
      '',
      '3. three',
      '4. four',
      '',
      '- [ ] not yet',
      '- [x] done',
    ].join('\n'));

    expect(html).toContain('<ul>');
    expect(html).toContain('<li>one</li>');
    expect(html).toContain('<ol start="3">');
    // The gfm task checkbox is an <input>; dropping it would quietly lose a
    // checkbox from every checklist in the wiki.
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked');
    expect(html).toContain('disabled');
  });

  it('still renders a table, with its column alignment', () => {
    const html = renderMarkdown([
      '| gauge | width |',
      '|:------|------:|',
      '| broad | 1676  |',
    ].join('\n'));

    expect(html).toContain('<table>');
    expect(html).toContain('<thead>');
    expect(html).toContain('<tbody>');
    expect(html).toContain('align="left"');
    expect(html).toContain('align="right"');
    expect(html).toContain('broad');
  });

  it('still renders a fenced code block, keeping its language class', () => {
    const html = renderMarkdown('```js\nconst x = 1;\n```');

    expect(html).toContain('<pre>');
    expect(html).toContain('class="language-js"');
    expect(html).toContain('const x = 1;');
  });

  it('still renders links and images, relative ones included', () => {
    const html = renderMarkdown([
      '[a page](https://example.com/page "a title")',
      '',
      '[an anchor](#section) and [a path](/entities/abc) and [a sibling](./other.md)',
      '',
      '![a diagram](https://example.com/d.png)',
    ].join('\n'));

    expect(html).toContain('href="https://example.com/page"');
    expect(html).toContain('title="a title"');
    expect(html).toContain('href="#section"');
    expect(html).toContain('href="/entities/abc"');
    expect(html).toContain('href="./other.md"');
    expect(html).toContain('<img src="https://example.com/d.png"');
  });

  it('keeps the wiki-link span and the attributes handleClick reads', () => {
    // The shape TextBlock's processWikiLinks builds.
    const html = renderMarkdown(
      '<span class="wiki-link" data-wiki-id="65f0" data-wiki-title="The Conductor">The Conductor</span> rode on.'
    );

    expect(html).toContain('class="wiki-link"');
    expect(html).toContain('data-wiki-id="65f0"');
    expect(html).toContain('data-wiki-title="The Conductor"');
    expect(html).toContain('rode on.');
  });

  it('answers empty for nothing at all', () => {
    expect(renderMarkdown('')).toBe('');
    expect(renderMarkdown(null)).toBe('');
    expect(renderMarkdown(undefined)).toBe('');
  });
});

describe('escapeHtml', () => {
  it('escapes everything that could close an attribute or open a tag', () => {
    expect(escapeHtml('a" onmouseover="alert(1)')).toBe('a&quot; onmouseover=&quot;alert(1)');
    expect(escapeHtml("<b>&'")).toBe('&lt;b&gt;&amp;&#39;');
  });

  it('answers empty for nothing, rather than "undefined"', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('the drop log', () => {
  it('names the block and every node it stripped, at the light tier', () => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});

    renderMarkdown('Kept.\n\n<script>alert(1)</script>\n\n<img src="x" onerror="alert(2)">', {
      source: 'text block b-log-1',
    });

    const lines = said.mock.calls.map(([line]) => line).filter(l => l.startsWith('[markdown:'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('text block b-log-1');
    expect(lines[0]).toContain('<script>');
    expect(lines[0]).toContain('onerror');
    // A light-tier line names where the change came from, not just what it is:
    // content vanishing from a note is the one failure a sanitizer introduces,
    // and the reader needs to know it was their own stored HTML that went.
    expect(lines[0]).toContain('source:');
    said.mockRestore();
  });

  it('says nothing when nothing was dropped', () => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});

    renderMarkdown('# A clean heading\n\nAnd a clean paragraph.', { source: 'text block b-log-2' });

    expect(said.mock.calls.filter(([line]) => String(line).startsWith('[markdown:'))).toHaveLength(0);
    said.mockRestore();
  });

  it('stays quiet at the off tier', () => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'off');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});

    renderMarkdown('<script>alert(1)</script>', { source: 'text block b-log-3' });

    expect(said.mock.calls.filter(([line]) => String(line).startsWith('[markdown:'))).toHaveLength(0);
    said.mockRestore();
  });

  it('does not repeat itself while a streaming reply re-renders', () => {
    localStorage.setItem('INLINE_EDIT_LOG_LEVEL', 'light');
    const said = vi.spyOn(console, 'log').mockImplementation(() => {});

    // Every delta re-renders the whole buffer; one line is the news, forty is
    // a flood that buries the next one.
    for (let i = 0; i < 4; i++) {
      renderMarkdown('<iframe src="https://evil.example/"></iframe>', { source: 'streaming reply' });
    }

    expect(said.mock.calls.filter(([line]) => String(line).startsWith('[markdown:'))).toHaveLength(1);
    said.mockRestore();
  });
});
