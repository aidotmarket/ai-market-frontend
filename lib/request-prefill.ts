export const REQUEST_FORM_PATH = '/requests/new';
const PREFIX = '#q=';
const BYTE_LIMIT = 192;
const encoder = new TextEncoder();

// Python's str.split() treats these as whitespace. The backend replaces
// ASCII controls first and then collapses whitespace.
function cleanQuery(query: string): string {
  return query.replace(/[\u0000-\u0020\u007f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu, ' ')
    .replace(/^ | $/g, '');
}

export function requestPrefillHref(query: string): string {
  const clean = cleanQuery(new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoder.encode(query)));
  if (!clean) return REQUEST_FORM_PATH;
  let bounded = clean;
  if (encoder.encode(clean).length > BYTE_LIMIT) {
    bounded = '';
    let remaining = BYTE_LIMIT - 3;
    for (const point of clean) {
      remaining -= encoder.encode(point).length;
      if (remaining < 0) break;
      bounded += point;
    }
    bounded += '…';
  }
  return REQUEST_FORM_PATH + PREFIX + encodeURIComponent(bounded);
}

export function readRequestPrefill(path: string, hash: string): string {
  if (path !== REQUEST_FORM_PATH || !hash.startsWith(PREFIX)) return '';
  const encoded = hash.slice(PREFIX.length);
  // One URI component, with no raw separators or extra fragment fields.
  if (encoded.length > BYTE_LIMIT * 3 || !/^(?:[\w.!~*'()-]|%[\da-f]{2})+(?![\s\S])/i.test(encoded)) return '';
  try {
    const decoded = decodeURIComponent(encoded);
    return encoder.encode(decoded).length <= BYTE_LIMIT ? cleanQuery(decoded) : '';
  } catch {
    return '';
  }
}

export function readRequestPrefillTarget(target: string): string {
  if (!target.startsWith(REQUEST_FORM_PATH + PREFIX)) return '';
  return readRequestPrefill(REQUEST_FORM_PATH, target.slice(REQUEST_FORM_PATH.length));
}
