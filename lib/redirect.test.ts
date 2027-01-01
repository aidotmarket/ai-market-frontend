import { describe, expect, it } from 'vitest';
import { validateListingRedirect, validateRedirect } from './redirect';
import { readRequestPrefillTarget, requestPrefillHref } from './request-prefill';

describe('validateRedirect', () => {
  it('allows only the static seller guide under /docs', () => {
    const path = '/docs/seller-ai';
    expect(validateRedirect(path)).toBe(path);
    expect(validateRedirect(encodeURIComponent(path))).toBe(path);
    for (const unsafe of ['/docs', '/docs/claude', path + '?profile=openai', path + '%3F', path + '#copy',
      path + '/', path + '/other', path + '-other', path + '%0A', '/docs/Seller-ai']) {
      expect(validateRedirect(unsafe, '')).toBe('');
    }
  });

  it('accepts only a booking UUID on the promotion return route', () => {
    const path = '/promote/7c1c23d9-d126-4a43-aef2-e4b7f582ee73';
    expect(validateRedirect(encodeURIComponent(path))).toBe(path);
    for (const unsafe of ['//evil.example' + path, '/promote/../dashboard', path + '/other', path + '%0A']) {
      expect(validateRedirect(unsafe, '')).toBe('');
    }
  });

  it('validates the payment-method return path with its query intact', () => {
    const target = '/dashboard/data-verification/payment-method/return?attempt=9bd1c6b2-1472-4a6c-9d6c-e61d14023163&session_id=cs_test_a1AbCdEf';

    expect(validateRedirect(target)).toBe(target);
    expect(validateRedirect(encodeURIComponent(target))).toBe(target);
  });

  it('accepts a request UUID with a response UUID query', () => {
    const target = '/requests/00000000-0000-4000-8000-000000000001?response_id=00000000-0000-4000-8000-000000000002';

    expect(validateRedirect(target)).toBe(target);
    expect(validateRedirect(encodeURIComponent(target))).toBe(target);
  });

  it('continues to decode request slug redirects', () => {
    expect(validateRedirect('/requests/retail-data?search=retail%20sales')).toBe('/requests/retail-data?search=retail sales');
  });

  it.each(['https%3A%2F%2Fexternal.example', '%255Cexternal.example', '%250A'])('rejects unsafe encoded request query value %s', (value) => {
    const path = '/requests/00000000-0000-4000-8000-000000000001';
    expect(validateRedirect(`${path}?response_id=${value}`, path)).toBe(path);
  });
});

describe('validateRedirect Terms acceptance return', () => {
  const FALLBACK = '/dashboard';

  it.each([
    ['/legal/terms/accept', '/legal/terms/accept'],
    ['/legal/terms/accept?context=seller', '/legal/terms/accept?context=seller'],
    // The login page receives the once-decoded value; the inner redirect is decoded once more.
    ['/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Flistings', '/legal/terms/accept?context=seller&redirect=/dashboard/listings'],
    ['%2Flegal%2Fterms%2Faccept%3Fcontext%3Dseller', '/legal/terms/accept?context=seller'],
    ['%252Flegal%252Fterms%252Faccept', '/legal/terms/accept'],
  ])('allows %s', (input, expected) => {
    expect(validateRedirect(input, FALLBACK)).toBe(expected);
  });

  it.each([
    '/legal', '/legal/terms', '/legal/terms/', '/legal/privacy', '/legal/terms/accept/',
    '/legal/terms/accept-other', '/legal/terms/acceptx', '/legal/terms/accept.json',
    '/legal/terms/accept/../../x', '/legal/terms/accept/%2e%2e/%2e%2e/x', '/legal/terms/accept%2F..%2F..%2Fx',
    '/legal/terms/accept#fragment', '/legal/terms/accept?context=seller#x', '/LEGAL/terms/accept',
    '/x/legal/terms/accept', 'legal/terms/accept', '/legal//terms/accept',
  ])('refuses near miss %s', (input) => {
    expect(validateRedirect(input, FALLBACK)).toBe(FALLBACK);
  });

  it.each([
    '//evil.example/legal/terms/accept', '%2F%2Fevil.example%2Flegal%2Fterms%2Faccept', '/\\evil.example/legal/terms/accept',
    '/legal/terms/accept\\evil', '/legal/terms/accept?x=\\evil.example', 'https://evil.example/legal/terms/accept',
    '/legal/terms/accept?redirect=https://evil.example', '/legal/terms/accept?redirect=https%3A%2F%2Fevil.example',
    '/legal/terms/accept?redirect=https%25253A%25252F%25252Fevil.example', 'javascript:alert(1)//legal/terms/accept',
    '/legal/terms/accept?x=%0A', '/legal/terms/accept?x=%0D%0ALocation:%20x', '/legal/terms/accept?x=%00',
    '/legal/terms/accept?x=%7F', '/legal/terms/accept?x=%C2%85', '/legal/terms/accept?x=%E2%80%A8', '/legal/terms/accept\n',
    '/legal/terms/accept?x=%E0%A4%A',
  ])('refuses hostile %s', (input) => {
    expect(validateRedirect(input, FALLBACK)).toBe(FALLBACK);
  });

  it('keeps a nested redirect usable and revalidated by the acceptance page', () => {
    const outer = new URL(validateRedirect('/legal/terms/accept?context=seller&redirect=%2Fdashboard%2Flistings'), 'https://ai.market');
    expect(outer.origin).toBe('https://ai.market');
    expect(validateRedirect(outer.searchParams.get('redirect'))).toBe('/dashboard/listings');
  });

  it.each([
    '/legal/terms/accept?redirect=%2F%2Fevil.example',
    '/legal/terms/accept?redirect=%2Flegal%2Fprivacy', '/legal/terms/accept?redirect=evil.example',
  ])('lets an unsafe nested redirect through only to fall back on the acceptance page: %s', (input) => {
    const outer = new URL(validateRedirect(input), 'https://ai.market');
    expect(outer.origin).toBe('https://ai.market');
    expect(outer.pathname).toBe('/legal/terms/accept');
    expect(validateRedirect(outer.searchParams.get('redirect'), FALLBACK)).toBe(FALLBACK);
  });
});

describe('validateListingRedirect', () => {
  it('accepts a single listing detail with a query and fragment', () => {
    const redirect = '/listings/signed-out-dataset?offer=annual#section';

    expect(validateListingRedirect(redirect)).toBe(redirect);
  });

  it.each([
    ['TAB', '/listings/safe?value=%09'],
    ['NUL', '/listings/safe?value=%00'],
    ['C0 control', '/listings/safe?value=%01'],
    ['DEL', '/listings/safe?value=%7f'],
    ['C1 control', '/listings/safe?value=%C2%85'],
    ['CRLF', '/listings/safe?value=%0d%0a'],
    ['Unicode line separator', '/listings/safe?value=%E2%80%A8'],
    ['Unicode paragraph separator', '/listings/safe#value=%E2%80%A9'],
  ])('rejects a decoded %s anywhere in the redirect', (_label, redirect) => {
    expect(validateListingRedirect(redirect)).toBe('');
  });

  it.each([
    ['malformed encoding', '/listings/safe?value=%E0%A4%A'],
    ['protocol-relative URL', '//evil.example/listings/safe'],
    ['external URL', 'https://evil.example/listings/safe'],
    ['backslash', '/listings/safe\\extra'],
    ['nested listing route', '/listings/safe/extra'],
  ])('rejects %s', (_label, redirect) => {
    expect(validateListingRedirect(redirect)).toBe('');
  });
});

describe('validateRedirect request prefill targets (HIGH-492-1)', () => {
  it.each([
    '95% confidence interval',
    'similar to https://physionet.org',
    'CSV/Parquet, 2023+ SKU: daily & weekly',
    'a=b?c#d@e',
    `"quoted" & 'single' #tag`,
    'Données météo 東京 данные',
  ])('returns a single-encoded /requests/new#q= target verbatim for %s', (query) => {
    const target = requestPrefillHref(query);
    expect(validateRedirect(target, '/listings')).toBe(target);
    expect(readRequestPrefillTarget(validateRedirect(target, '/listings'))).toBe(query);
  });

  it.each([
    '//evil.example/requests/new#q=x',
    'https://evil.example/requests/new#q=x',
    '/\\evil.example/requests/new#q=x',
    '/requests/new#q=x//evil.example',
    '/requests/new#q=https://evil.example',
    '/requests/new#q=ok&next=//evil.example',
    '/requests/new#q=a#q=b',
    '/requests/new#q=%ZZ',
    '/requests/new#q=x%0d%0aLocation:%20https://evil.example',
    '/requests/newer#q=x',
    '/requests/new/..//evil.example#q=x',
    '%2F%2Fevil.example%2Frequests%2Fnew%23q%3Dx',
    'javascript:alert(1)//requests/new#q=x',
  ])('keeps a malformed prefill target %s on this site', (target) => {
    const result = validateRedirect(target, '/listings');
    const url = new URL(result, 'https://ai.market');
    expect(url.origin).toBe('https://ai.market');
    expect(result.startsWith('/')).toBe(true);
    expect(result.startsWith('//')).toBe(false);
    expect(result).not.toMatch(/\\|:\/\//);
    // None of these is an exact /requests/new#q=<one component> target, so none skips the decoding checks.
    expect(readRequestPrefillTarget(target)).toBe('');
  });

  it.each(['//evil.example', 'https://evil.example/x?y=1#z', '\\evil.example'])(
    'keeps search text that looks like an address %s inside the fragment',
    (query) => {
      const target = requestPrefillHref(query);
      const url = new URL(validateRedirect(target, '/listings'), 'https://ai.market');
      expect(url.href).toBe(`https://ai.market${target}`);
      expect(url.pathname).toBe('/requests/new');
      expect(url.search).toBe('');
      expect(readRequestPrefillTarget(url.pathname + url.hash)).toBe(query);
    },
  );
});
