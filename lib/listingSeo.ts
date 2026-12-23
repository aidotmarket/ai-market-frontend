/**
 * Listing page SEO helpers (S2179 C2).
 *
 * - `<title>`: the root layout appends " | ai.market", so the listing part is
 *   cut on a word boundary to keep the rendered document title <= 65 chars.
 * - Meta description: 140-160 chars, cut on a word boundary (never mid-word),
 *   padded with neutral marketplace context when the approved copy is short.
 * - Canonical redirect: legacy `seller-<uuid>` (or any historical) slugs
 *   permanently redirect to the listing's canonical keyword slug.
 */
import { plainTextExcerpt } from '@/lib/plainTextExcerpt';

export const TITLE_TEMPLATE_SUFFIX = ' | ai.market';
export const MAX_DOCUMENT_TITLE_LENGTH = 65;
export const MAX_LISTING_TITLE_LENGTH = MAX_DOCUMENT_TITLE_LENGTH - TITLE_TEMPLATE_SUFFIX.length;
export const META_DESCRIPTION_MIN_LENGTH = 140;
export const META_DESCRIPTION_MAX_LENGTH = 160;
const ELLIPSIS = '…';

// Padding must be true for every ordinary listing page, including listings that
// cannot be bought right now (pending terms, held, paused) or have no schema or
// licence. Each page always shows the price, the question form and the
// non-custodial notice; claims beyond that belong to the seller's own copy.
const CONTEXT_SENTENCES = [
  'Listed on ai.market, the non-custodial data marketplace.',
  'See the price and the full listing details, and ask the seller a question.',
  'View the listing on ai.market.',
];

function collapse(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * Cut `value` to at most `max` chars on a word boundary. When text is removed
 * the result ends with a single-character ellipsis (counted in `max`) placed
 * after a whole word, never inside one.
 */
export function truncateOnWordBoundary(value: string, max: number): string {
  const text = collapse(value);
  if (text.length <= max) return text;
  const budget = max - ELLIPSIS.length;
  const window = text.slice(0, budget + 1);
  const boundary = window.lastIndexOf(' ');
  // A single word longer than the budget has no boundary; drop it entirely
  // rather than emitting a broken word.
  const kept = boundary > 0 ? window.slice(0, boundary) : '';
  const trimmed = kept.replace(/[\s,;:.!?\-–—(]+$/u, '');
  return trimmed ? `${trimmed}${ELLIPSIS}` : '';
}

/** Listing part of the `<title>`; the layout template adds " | ai.market". */
export function listingSeoTitle(title: string | null | undefined): string {
  return truncateOnWordBoundary(title ?? '', MAX_LISTING_TITLE_LENGTH) || 'Dataset';
}

/** The longest run of complete sentences from the start of `text` within `max` chars. */
function wholeSentences(text: string, max: number): string {
  let end = 0;
  for (const match of text.matchAll(/[.!?](?=\s)/gu)) {
    if (match.index + 1 > max) break;
    end = match.index + 1;
  }
  return text.slice(0, end);
}

function endSentence(text: string): string {
  return /[.!?…]$/u.test(text) ? text : `${text}.`;
}

/**
 * 140-160 char meta description built from approved listing copy.
 * Empty input stays empty so withheld summaries keep falling back to the
 * site description. `pad: false` (generated samples, public-source
 * references) only cleans and truncates, never adding purchase wording.
 */
export function listingMetaDescription(source: string | null | undefined,
  options: {category?: string | null, pad?: boolean} = {}): string {
  const base = collapse(plainTextExcerpt(source ?? ''));
  if (!base) return '';
  let kept = base;
  if (base.length > META_DESCRIPTION_MAX_LENGTH) {
    // Keep whole sentences where one fits, so a cut never drops the end of a
    // seller's sentence (for example "commercial use except resale").
    const sentences = wholeSentences(base, META_DESCRIPTION_MAX_LENGTH);
    if (sentences.length >= META_DESCRIPTION_MIN_LENGTH) return sentences;
    if (!sentences || options.pad === false) return truncateOnWordBoundary(base, META_DESCRIPTION_MAX_LENGTH);
    kept = sentences;
  }
  if (kept.length >= META_DESCRIPTION_MIN_LENGTH || options.pad === false) return kept;
  let text = endSentence(kept);
  const category = options.category ? collapse(options.category) : '';
  const context = category
    ? [`${category} data listed on ai.market, the non-custodial data marketplace.`, ...CONTEXT_SENTENCES.slice(1)]
    : CONTEXT_SENTENCES;
  for (const sentence of context) {
    if (text.length >= META_DESCRIPTION_MIN_LENGTH) break;
    text = `${text} ${sentence}`;
  }
  return truncateOnWordBoundary(text, META_DESCRIPTION_MAX_LENGTH);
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
  version: string | null = null, lang: string | null = null): string | null {
  // The route param may arrive decoded or still encoded; either form matching
  // means this is already the canonical URL (a slug with a literal "%41" would
  // otherwise redirect to itself forever).
  if (!isSafeCanonicalSlug(canonicalSlug) || requestedSlug === canonicalSlug
    || safeDecode(requestedSlug) === canonicalSlug) return null;
  const params = new URLSearchParams();
  if (version !== null) params.set('version', version);
  if (lang !== null && /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(lang)) params.set('lang', lang);
  const serialized = params.toString();
  const query = serialized ? `?${serialized}` : '';
  return `/listings/${encodeURIComponent(canonicalSlug)}${query}`;
}
