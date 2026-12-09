/**
 * The one place markdown becomes HTML (KOL-176).
 *
 * Two surfaces render stored markdown through `v-html`: a text block
 * (`TextBlock.vue`) and a chat message (`ChatPanel.vue`). Both used to call
 * `marked.parse` and hand the result straight to the DOM, and `marked` has had
 * no `sanitize` option since v5 — it passes raw HTML through verbatim, by
 * design. So `<img src=x onerror=…>` typed into a text block executed in the
 * browser of whoever read the entity next.
 *
 * That is not a theoretical hole in a multi-tenant product. Three writers put
 * text into a block that is not the reader's own:
 *   - **another member of the workspace** — invites shipped with KOL-124, so a
 *     workspace holds an owner, editors and viewers, and auth is a session
 *     cookie: a block written by an editor runs with the *owner's* session when
 *     the owner opens the entity;
 *   - **the generator** — `draftNormalizer.js` turns a model's `body` into a
 *     text block, from a document the user pasted or uploaded, so a hostile
 *     source file reaches the same `v-html`;
 *   - **`POST /import`**, which takes a graph file whole.
 * And model output in the chat panel echoes workspace content back.
 *
 * **Storage is untouched.** The markdown is kept verbatim and sanitized at
 * render, so there is no migration, nothing a user already wrote is lost, and
 * the fix covers every existing row the moment it is next read. Filtering on
 * write would do the opposite: it would mangle legitimate markdown and leave
 * every row written before it unprotected.
 *
 * ─── What survives ─────────────────────────────────────────────────────────
 * The allowlist below is what `marked` actually emits for this wiki, verified
 * against its output: headings, lists (including gfm task checkboxes), tables
 * with their alignment, fenced code, links, images, emphasis, blockquotes,
 * rules — plus `span` and the `class` / `data-wiki-id` / `data-wiki-title`
 * attributes `TextBlock`'s `handleClick` reads to follow a `[[wiki link]]`.
 * Everything else goes: `script`, `style`, `iframe`, `object`, `embed`,
 * `form`, every `on*` handler, and `javascript:` / `data:` URLs. It is an
 * allowlist and not a denylist on purpose — a tag nobody thought of is then
 * dropped rather than rendered.
 *
 * ─── Tiered debug logging ──────────────────────────────────────────────────
 * Shares the inline editor's knob, `localStorage.INLINE_EDIT_LOG_LEVEL`
 * (off | light | normal | verbose, default light), because it is the same
 * question from the other end: what happened to the text in this block.
 *   light — a render that dropped something, naming the block (or the chat
 *           message) and every node and attribute removed. Content silently
 *           vanishing from a note is the one failure a sanitizer introduces,
 *           and it leaves no other trace: the block just renders short.
 *           A clean render says nothing.
 */
import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.use({ breaks: true, gfm: true });

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

function markdownLog(level, msg) {
  let configured = null;
  try { configured = localStorage.getItem('INLINE_EDIT_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[configured] ?? LEVELS.light) >= LEVELS[level]) console.log(`[markdown:${level}] ${msg}`);
}

/**
 * Every element `marked` produces for this wiki, and nothing else.
 *
 * `input` is here for gfm task lists (`- [x] done` renders a *disabled*
 * checkbox) — dropping it would quietly lose a checkbox from every checklist
 * in the wiki, which is exactly the regression the drop log exists to catch.
 */
export const ALLOWED_TAGS = [
  'p', 'br', 'hr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'strong', 'em', 'b', 'i', 'del', 's', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'input',
  'a', 'img', 'span',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
];

/**
 * `align` is how `marked` writes table alignment (`<th align="center">`),
 * `start` is a list that does not begin at 1, and `type`/`checked`/`disabled`
 * belong to the task-list checkbox. `class` carries both `language-js` on a
 * fenced block and `wiki-link` on a wiki link; the two `data-wiki-*`
 * attributes are what `handleClick` reads to open the linked entity.
 *
 * Deliberately absent: `style` (an attacker-controlled stylesheet can cover
 * the page even with no script in it), `id` and `name` (DOM clobbering), and
 * every `on*` handler.
 */
export const ALLOWED_ATTR = [
  'href', 'src', 'alt', 'title',
  'class', 'align', 'start',
  'type', 'checked', 'disabled',
  'data-wiki-id', 'data-wiki-title',
];

/**
 * Schemes a link or an image may use. The two trailing branches are what keep
 * ordinary relative links working — `#anchor`, `/entities/x`, `./y.png`, and a
 * bare `word` — while `javascript:` and `data:` match nothing and are dropped.
 * This is DOMPurify's own default pattern narrowed to the schemes this product
 * has a use for.
 */
const SAFE_URI = /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

const PURIFY_CONFIG = {
  ALLOWED_TAGS,
  ALLOWED_ATTR,
  ALLOWED_URI_REGEXP: SAFE_URI,
  // The two `data-wiki-*` attributes above are listed one by one; a blanket
  // "any data-* attribute" would not be an allowlist.
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
  // Text inside a dropped wrapper is kept (a stray `<div>` loses the div, not
  // the paragraph); DOMPurify drops the *contents* of `script` and `style`
  // regardless, which is the case where keeping them would be absurd.
  KEEP_CONTENT: true,
};

/** `&`, `<`, `>`, `"`, `'` → entities, so a value cannot close its attribute. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * The document wrapper DOMPurify parses into and then unwraps. It reports that
 * unwrap in `removed` like any other dropped element — once, on every single
 * render, clean or not — so without this filter the drop log would fire for
 * every block in the wiki and say nothing. (Markdown containing a literal
 * `<body>` is folded into this same wrapper by the parser, so nothing real
 * hides behind the filter.)
 */
const WRAPPER_NODES = new Set(['body', 'html', 'head']);

function isWrapperUnwrap(entry) {
  if (entry?.attribute) return false;
  const name = (entry?.element ?? entry?.node)?.nodeName?.toLowerCase();
  return !!name && WRAPPER_NODES.has(name);
}

/** `<script>`, or `onerror on <img>` — what the log names. */
function describeRemoved(entry) {
  if (entry?.attribute) {
    const name = entry.attribute.name ?? entry.attribute.nodeName ?? 'an attribute';
    const from = entry.from?.nodeName?.toLowerCase();
    return from ? `${name} on <${from}>` : name;
  }
  const node = entry?.element ?? entry?.node;
  const name = node?.nodeName?.toLowerCase();
  if (!name) return 'an unnamed node';
  return name.startsWith('#') ? name : `<${name}>`;
}

/**
 * The streaming chat message re-renders on every delta, so an unsanitary
 * partial reply would otherwise repeat the same line dozens of times. Only a
 * *change* in what was dropped is worth a line.
 */
let lastDropLine = null;

/**
 * Markdown in, safe HTML out.
 *
 * @param {string} markdown the stored source, verbatim
 * @param {{source?: string}} [opts] names the block or message, for the log
 * @returns {string} HTML it is safe to hand to `v-html`
 */
export function renderMarkdown(markdown, { source = 'markdown' } = {}) {
  const text = typeof markdown === 'string' ? markdown : (markdown == null ? '' : String(markdown));
  if (!text) return '';

  const parsed = marked.parse(text);
  const clean = DOMPurify.sanitize(parsed, PURIFY_CONFIG);

  const removed = (DOMPurify.removed ?? []).filter(entry => !isWrapperUnwrap(entry));
  if (removed.length) {
    const line = `${source}: ${removed.length} item(s) dropped by the sanitizer before rendering — ${removed.map(describeRemoved).join(', ')} (source: HTML in the stored markdown this ${source.startsWith('text block') ? 'block' : 'message'} is rendered from)`;
    if (line !== lastDropLine) {
      lastDropLine = line;
      markdownLog('light', line);
    }
  }

  return clean;
}
