// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { validateRedirect } from './redirect';
import {
  SELLER_TERMS_ACCEPT_PATH, WORKSPACE_PUBLISH_RETURN, sellerTermsAcceptHref, sellerTermsRefusal, sellerTermsReturnPath,
  stashForTermsReturn, takeTermsReturnStash,
} from './seller-terms-refusal';

const failure = (status: number | undefined, detail: unknown) => ({ response: { status, data: { detail } } });

describe('sellerTermsRefusal', () => {
  it('recognises the backend refusal and the retryable outage exactly', () => {
    expect(sellerTermsRefusal(failure(403, {
      code: 'TERMS_ACCEPTANCE_REQUIRED', terms_url: 'x', acceptance_url: 'y', web_path: '/legal/terms/accept?context=seller',
    }))).toBe('acceptance_required');
    // The pre-existing listing-create gate sends the same code without web_path.
    expect(sellerTermsRefusal(failure(403, { code: 'TERMS_ACCEPTANCE_REQUIRED' }))).toBe('acceptance_required');
    expect(sellerTermsRefusal(failure(503, { code: 'TERMS_CHECK_UNAVAILABLE', retryable: true }))).toBe('check_unavailable');
  });

  it.each([
    ['another 403 code', failure(403, { code: 'SELLER_SUSPENDED' })],
    ['a 403 string detail', failure(403, 'TERMS_ACCEPTANCE_REQUIRED')],
    ['a 403 without detail', failure(403, undefined)],
    ['the Terms code on 401', failure(401, { code: 'TERMS_ACCEPTANCE_REQUIRED' })],
    ['the Terms code on 503', failure(503, { code: 'TERMS_ACCEPTANCE_REQUIRED' })],
    ['the outage code on 403', failure(403, { code: 'TERMS_CHECK_UNAVAILABLE' })],
    ['the outage code on 500', failure(500, { code: 'TERMS_CHECK_UNAVAILABLE' })],
    ['another 503', failure(503, 'Listing publication is unavailable')],
    ['a code without status', failure(undefined, { code: 'TERMS_ACCEPTANCE_REQUIRED' })],
    ['a code at the top level', { response: { status: 403, data: { code: 'TERMS_ACCEPTANCE_REQUIRED' } } }],
    ['a plain error', new Error('TERMS_ACCEPTANCE_REQUIRED')],
    ['nothing', undefined],
  ])('ignores %s', (_name, error) => {
    expect(sellerTermsRefusal(error)).toBeNull();
  });
});

describe('sellerTermsAcceptHref', () => {
  it.each([
    '/dashboard/listings/listing-1/edit',
    '/dashboard/gateways/gateway-1',
    WORKSPACE_PUBLISH_RETURN,
    '/dashboard/seller-workspace?draft_id=11111111-1111-4111-8111-111111111111',
    '/listings/retail',
  ])('returns to %s through the acceptance page validator', path => {
    const href = sellerTermsAcceptHref(path);
    expect(href.startsWith(`${SELLER_TERMS_ACCEPT_PATH}&redirect=`)).toBe(true);
    const redirect = new URL(href, 'https://ai.market').searchParams.get('redirect');
    expect(redirect).toBe(path);
    expect(validateRedirect(redirect, '/fallback')).toBe(path);
  });

  it.each([
    'https://evil.test/dashboard', '//evil.test/dashboard', '/\\evil.test', '/settings', '/dashboardx', '/legal/terms',
    '/dashboard/%2F%2Fevil.test', '/dashboard\n', '/dashboard/a b', '', null, undefined,
  ])('omits an inadmissible return %s', path => {
    expect(sellerTermsReturnPath(path)).toBeNull();
    expect(sellerTermsAcceptHref(path)).toBe(SELLER_TERMS_ACCEPT_PATH);
  });
});

describe('Terms return stash', () => {
  afterEach(() => sessionStorage.clear());

  it('is read once', () => {
    stashForTermsReturn('key', { title: 'Kept' });
    expect(takeTermsReturnStash('key')).toEqual({ title: 'Kept' });
    expect(takeTermsReturnStash('key')).toBeUndefined();
  });

  it('ignores unreadable entries', () => {
    sessionStorage.setItem('key', '{');
    expect(takeTermsReturnStash('key')).toBeUndefined();
  });
});
