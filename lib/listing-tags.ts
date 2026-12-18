import { caseFold } from './unicode-case-fold';

// Keep in sync with app/schemas/listing_tags.py in ai-market-backend.
export const tagSeparators = /[,;\r\n\u0085\u2028\u2029]/;
export const MAX_TAG_LENGTH = 40;
export const TAG_LENGTH_HINT = `Tags can be up to ${MAX_TAG_LENGTH} characters — split long phrases into separate tags`;
export const MAX_DRAFT_TAGS_TEXT_LENGTH = 1000;

// Python str.split() also treats U+001C–U+001F as whitespace.
const tagWhitespace = /[\p{White_Space}\u001c-\u001f]+/u;

export function tagTooLong(tag: string) {
  return [...tag].length > MAX_TAG_LENGTH;
}

export function normalizeListingTags(values: readonly string[], { keepOverlong = false } = {}) {
  const tags: string[] = [];
  const seen = new Set<string>();
  const seenOverlong = new Set<string>();

  for (const value of values) {
    for (const part of value.split(tagSeparators)) {
      const tag = part.split(tagWhitespace).filter(Boolean).join(' ');
      if (!tag) continue;

      // The backend checks length before deduplication. Retain invalid chips for removal.
      const keys = keepOverlong && tagTooLong(tag) ? seenOverlong : seen;
      const key = caseFold(tag);
      if (keys.has(key)) continue;
      keys.add(key);
      tags.push(tag);
    }
  }
  return tags;
}
