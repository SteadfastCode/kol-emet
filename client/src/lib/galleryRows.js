/**
 * The gallery block's row rules, shared by the two surfaces that edit them
 * (KOL-201): the inline editor on `GalleryBlock.vue` and the whole-entity
 * editor's row list in `EntityEditor.vue`.
 *
 * It exists because there are two of them. KOL-150 named the missing half —
 * "client-side URL validation that would stop the gallery 400 before it is
 * sent" — and the moment a second surface edits the same rows, a per-surface
 * copy of the rules is a copy that drifts. So both call `checkGalleryRows`,
 * and neither one states a rule of its own.
 *
 * ─── What it checks, and why only these ─────────────────────────────────────
 *
 * Exactly what the server already refuses, in the same order, so a row this
 * passes is a row `blockDataError` accepts (`server/src/models/Entity.js`,
 * `galleryDataError`). The client is being taught the rules the server
 * enforces — it is not given new ones:
 *
 *   - `url` is required. A row with *nothing* in it is dropped rather than
 *     refused, because someone adds a row and changes their mind and that must
 *     not cost the whole save (the pruning KOL-150 put in `EntityEditor.save`).
 *     A row with a caption and no URL is refused instead of dropped: dropping
 *     it throws away text the user typed, which is the bug class KOL-156 is
 *     about, and removing the row is one click away.
 *   - the scheme is **parsed, never pattern-matched** — `new URL()` decides,
 *     exactly as the server does, because a regex over a URL is how
 *     `javascript:` gets in past one (whitespace, control characters, case,
 *     nested schemes).
 *   - `MAX_IMAGE_URL_LENGTH`, `MAX_IMAGE_CAPTION_LENGTH`, `MAX_GALLERY_IMAGES`.
 *
 * The caps are duplicated rather than imported: `client/` and `server/` are
 * separate packages with no shared module, so the numbers live twice and the
 * server is the one that decides. If they are changed there, change them here.
 *
 * Every message names its row ("Image 3: …"). The surfaces render each message
 * beside the row it is about, so the number is redundant to someone looking at
 * the screen and is the whole message to someone hearing it read out.
 *
 * ─── Tiered debug logging ───────────────────────────────────────────────────
 * localStorage.GALLERY_LOG_LEVEL = off | light | normal | verbose (default
 * light) — one setting for the whole gallery, reader and editors; see
 * `GalleryBlock.vue` for what the reader logs at each tier.
 *   off     — nothing
 *   light   — every save a gallery editor refused to send and the row that
 *             refused it, naming which surface asked. A refused-before-send
 *             save makes no request, so it leaves no trace in the network tab
 *             and none on the server: the screen is the only other witness.
 *   normal  — light, plus the rows a passing check is about to send
 *   verbose — normal, plus every URL in order
 */

// Mirrors server/src/models/Entity.js. 2048 is the conventional safe URL
// ceiling; the caption is a line of prose under a picture, not a text block;
// 24 rows is what keeps a generated or imported block from being unbounded.
export const MAX_GALLERY_IMAGES = 24;
export const MAX_IMAGE_URL_LENGTH = 2048;
export const MAX_IMAGE_CAPTION_LENGTH = 300;
const IMAGE_URL_PROTOCOLS = ['http:', 'https:'];

const LEVELS = { off: 0, light: 1, normal: 2, verbose: 3 };

/** The gallery's tiered logger — the reader and both editors share it. */
export function galleryLog(level, msg) {
  let setting = null;
  try { setting = localStorage.getItem('GALLERY_LOG_LEVEL'); } catch { /* storage blocked */ }
  if ((LEVELS[setting] ?? LEVELS.light) >= LEVELS[level]) console.log(`[gallery:${level}] ${msg}`);
}

/** A row's field as the server would store it: a trimmed string, always. */
const text = (value) => (value == null ? '' : String(value).trim());

/** A URL quoted inside a message, short enough that the message stays one. */
function quoted(url) {
  return url.length > 60 ? `"${url.slice(0, 60)}…"` : `"${url}"`;
}

/**
 * Checks one gallery's rows against the server's rules, before anything is
 * sent.
 *
 * @param {Array} rows the rows on screen, as `[{ url, caption }]`
 * @returns {{
 *   images: {url: string, caption: string}[],
 *   rowErrors: string[],
 *   blockError: string,
 *   ok: boolean,
 * }}
 *   `images` is what to send — trimmed, with the blank rows dropped — and is
 *   only meaningful when `ok`. `rowErrors` is indexed by **row on screen**, not
 *   by position in `images`, so a surface can put each message beside the row
 *   that earned it; `''` for a row with nothing wrong. `blockError` is about
 *   the gallery as a whole (there is one such rule: how many rows).
 */
export function checkGalleryRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const rowErrors = list.map(() => '');
  const images = [];
  // Rows that are not dropped — what would be sent if every one of them passed,
  // which is the number the server's cap is about.
  let carried = 0;

  list.forEach((row, i) => {
    const url = text(row?.url);
    const caption = text(row?.caption);
    const at = `Image ${i + 1}`;

    // An empty row is someone changing their mind, not a mistake to report.
    if (!url && !caption) return;
    carried += 1;

    if (!url) {
      rowErrors[i] = `${at} has a caption but no URL. Add the image's address, or remove the row.`;
      return;
    }
    if (url.length > MAX_IMAGE_URL_LENGTH) {
      rowErrors[i] = `${at}: the URL is ${url.length} characters, longer than the ${MAX_IMAGE_URL_LENGTH} allowed.`;
      return;
    }

    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      rowErrors[i] = `${at}: ${quoted(url)} is not a full URL — it has to start with https:// or http://.`;
      return;
    }
    if (!IMAGE_URL_PROTOCOLS.includes(parsed.protocol)) {
      rowErrors[i] = `${at}: the ${parsed.protocol} scheme is not allowed — an image URL has to start with https:// or http://.`;
      return;
    }

    if (caption.length > MAX_IMAGE_CAPTION_LENGTH) {
      rowErrors[i] = `${at}: the caption is ${caption.length} characters, longer than the ${MAX_IMAGE_CAPTION_LENGTH} allowed.`;
      return;
    }

    images.push({ url, caption });
  });

  const blockError = carried > MAX_GALLERY_IMAGES
    ? `This gallery has ${carried} images, more than the ${MAX_GALLERY_IMAGES} a gallery block allows. Remove ${carried - MAX_GALLERY_IMAGES}.`
    : '';

  return {
    images,
    rowErrors,
    blockError,
    ok: !blockError && rowErrors.every((e) => !e),
  };
}

/**
 * The light-tier line for a check that refused, naming the surface that asked
 * and the first row that refused it — a refused save sends nothing, so this is
 * the only record outside the screen.
 *
 * @param {object} check what `checkGalleryRows` returned
 * @param {string} source which surface asked, as a reader would name it
 */
export function logGalleryRefusal(check, source) {
  const first = check.rowErrors.find(Boolean);
  const reason = check.blockError || first || 'no reason recorded';
  const extra = check.rowErrors.filter(Boolean).length;
  galleryLog('light', `not sent: ${reason}${extra > 1 ? ` (and ${extra - 1} more row(s))` : ''} (source: Save in ${source}, checked before anything was sent)`);
}

/**
 * The normal/verbose counterpart, for a check that passed.
 *
 * @param {object} check what `checkGalleryRows` returned
 * @param {string} source which surface asked
 */
export function logGalleryAccepted(check, source) {
  galleryLog('normal', `sending ${check.images.length} row(s) (source: Save in ${source})`);
  galleryLog('verbose', `urls as sent: ${check.images.map((i) => i.url).join(', ') || '(none)'}`);
}
