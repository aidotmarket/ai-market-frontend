import { expect, it } from 'vitest';
import { syntheticHeldAgreement } from '@/tests/fixtures/held-checkout-agreement';
import { heldAgreementRefusal, readHeldAgreement } from './checkout-held-agreement';

const agreement = syntheticHeldAgreement();

it('verifies exact UTF-8 bytes and retains the server strings', () => {
  expect(readHeldAgreement(agreement)).toEqual(agreement);
  expect(readHeldAgreement(syntheticHeldAgreement('synthetic-2', 'Sample 👋\r\n'))?.text).toBe('Sample 👋\r\n');
});

it.each([
  undefined, null, [], {}, { ...agreement, version: '\t' }, { ...agreement, checkbox: 1 },
  { ...agreement, checkbox: 'Malformed UTF-16 \uD800' },
  { ...agreement, sha256: agreement.sha256 + '\n' }, { ...agreement, text: agreement.text.trim() },
  syntheticHeldAgreement('synthetic-2', 'Malformed UTF-16 \uD800'),
])('rejects invalid instruments (%j)', value => {
  expect(readHeldAgreement(value)).toBeNull();
});

it('uses only the structured refusal for the expected HTTP status', () => {
  expect(heldAgreementRefusal({ response: { status: 422, data: { detail: { code: 'HELD_AGREEMENT_REQUIRED', agreement } } } }))
    .toEqual({ agreement });
  expect(heldAgreementRefusal({ response: { status: 409, data: { detail: { code: 'HELD_AGREEMENT_REQUIRED', agreement } } } }))
    .toEqual({ agreement: null });
  expect(heldAgreementRefusal({ response: { status: 409, data: { detail: { code: 'HELD_AGREEMENT_STALE', agreement } } } }))
    .toEqual({ agreement });
});
