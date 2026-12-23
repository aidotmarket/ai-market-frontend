/**
 * Listing page SEO helpers (S2179 C2).
 *
 * - `<title>`: the root layout appends " | ai.market", so the listing part is
 *   cut to keep the rendered document title <= 65 chars.
 * - Meta description: the seller's own text, cleaned of Markdown and cut to
 *   160 chars. Nothing is added; short text stays short.
 * - A cut always ends in "…" so readers can see that text is missing.
 * - Canonical redirect: legacy `seller-<uuid>` (or any historical) slugs
 *   permanently redirect to the listing's canonical keyword slug.
 */
import { plainTextExcerpt } from '@/lib/plainTextExcerpt';

export const TITLE_TEMPLATE_SUFFIX = ' | ai.market';
export const MAX_DOCUMENT_TITLE_LENGTH = 65;
export const MAX_LISTING_TITLE_LENGTH = MAX_DOCUMENT_TITLE_LENGTH - TITLE_TEMPLATE_SUFFIX.length;
export const META_DESCRIPTION_MAX_LENGTH = 160;
const ELLIPSIS = '…';

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Whole user-perceived characters (never half a surrogate pair or a combined character) within `budget` UTF-16 units. */
function cutCharacters(text: string, budget: number): string {
  let kept = '';
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    if (kept.length + segment.length > budget) break;
    kept += segment;
  }
  return kept;
}

/**
 * Cut `value` to at most `max` chars, ending in "…" (counted in `max`) when
 * text is removed. Cuts after a whole word; text without a usable word
 * boundary (Chinese, Japanese, one very long token) is cut by whole characters.
 */
export function truncateOnWordBoundary(value: string, max: number): string {
  const text = collapse(value);
  if (text.length <= max) return text;
  const budget = max - ELLIPSIS.length;
  const characters = cutCharacters(text, budget);
  // A boundary in the first half would throw away most of the text (e.g. a
  // short Latin prefix before Chinese text), so cut by characters instead.
  const boundary = text.slice(0, budget + 1).lastIndexOf(' ');
  const kept = boundary >= budget / 2 ? text.slice(0, boundary) : characters;
  const trimmed = kept.replace(/[\s,;:.!?\-–—(、，。；：]+$/u, '');
  return `${trimmed || kept}${ELLIPSIS}`;
}

/** Listing part of the `<title>`; the layout template adds " | ai.market". */
export function listingSeoTitle(title: string | null | undefined): string {
  return truncateOnWordBoundary(title ?? '', MAX_LISTING_TITLE_LENGTH) || 'Dataset';
}

/**
 * Meta description: the seller's text without Markdown, cut to 160 chars.
 * Empty input stays empty so withheld summaries keep falling back to the
 * site description.
 */
export function listingMetaDescription(source: string | null | undefined): string {
  return truncateOnWordBoundary(plainTextExcerpt(source ?? ''), META_DESCRIPTION_MAX_LENGTH);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function isSafeCanonicalSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && slug.length > 0 && slug !== '.' && slug !== '..'
    && !/[\x00-\x1f\x7f/\\]/.test(slug);
}

/**
 * Path to permanently redirect to when the requested slug is not the
 * listing's canonical slug (e.g. a legacy `seller-<uuid>` link), else null.
 */
export function canonicalListingRedirect(requestedSlug: string, canonicalSlug: string | null | undefined,
  version: string | null = null): string | null {
  // The route param may arrive decoded or still encoded; either form matching
  // means this is already the canonical URL (a slug with a literal "%41" would
  // otherwise redirect to itself forever).
  if (!isSafeCanonicalSlug(canonicalSlug) || requestedSlug === canonicalSlug
    || safeDecode(requestedSlug) === canonicalSlug) return null;
  const query = version === null ? '' : `?${new URLSearchParams({ version })}`;
  return `/listings/${encodeURIComponent(canonicalSlug)}${query}`;
}
