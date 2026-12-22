import axios from 'axios';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconcileListingOpenReceipt } from './inquiry-open-receipt';
import { advanceAuthSessionOwner } from '@/lib/auth-session-owner';
import {
  createListingReceiptProvider,
  type ListingDeliveryReceipt, type ListingOpenReceiptBinding, type ListingReceiptReader, type ListingReceiptScope,
} from '@/lib/continuity/listing-receipts';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';

const uuid = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;
const buyer = uuid('01');
const listing = uuid('02');
const inquiry = uuid('03');
const message = uuid('04');
const scope: ListingReceiptScope = {
  kind: 'listing', resourceId: listing, sellerId: uuid('05'), accountId: buyer,
  visitId: 'visit', generation: 'generation', flowId: 'flow',
  destination: '/listings/synthetic', sessionGeneration: 'session-generation',
};
const authority = { actor: buyer, isCurrent: () => true };
const bearer = (sub: string) => `e30.${btoa(JSON.stringify({ sub, jti: 'synthetic' }))}.synthetic`;
const a = { kind: 'draft', question: { id: 'a', draftRevision: 1 } } as const;
const b = { kind: 'draft', question: { id: 'b', draftRevision: 2 } } as const;
const draftA = { scope, question: a.question, text: '¿Incluye etiquetas? 資料' };
const turn = { kind: 'turn', ordinal: 1 } as const;
const attemptA = { question: a.question, number: 1, commandId: uuid('06') };
const attemptB = { question: b.question, number: 1, commandId: uuid('07') };
const bindingA = { scope, attempt: attemptA, targetInquiryId: inquiry };
const bindingB = { scope, attempt: attemptB };
const unknown = { outcome: 'unknown', canIssue: false };
const unavailable = { status: 'unavailable' } as const;
const positive = () => Response.json({ inquiry_id: inquiry, message_id: message });
const missing = () => Response.json({ detail: 'Inquiry command receipt not found' }, { status: 404 });
const fetchTransport = vi.fn<(request: Request) => Promise<Response>>();

beforeEach(() => {
  advanceAuthSessionOwner(false);
  useAuthStore.setState({
    user: { id: buyer, role: 'buyer' } as User,
    token: bearer(buyer), isAuthenticated: true, isLoading: false, hydrated: true,
  });
  fetchTransport.mockReset().mockImplementation(async () => positive());
  vi.stubGlobal('fetch', fetchTransport);
  vi.spyOn(axios, 'post').mockRejectedValue(new Error('Unexpected non-fetch transport'));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function providerWithInventory(...receipts: ListingDeliveryReceipt[]) {
  const reader = vi.fn<ListingReceiptReader>().mockResolvedValue({ status: 'ready', scope, receipts });
  const provider = createListingReceiptProvider(reader);
  const model = provider.bind(scope)!;
  return { reader, provider, model };
}

function holdReceipt() {
  let respond!: (response: Response) => void;
  fetchTransport.mockReturnValueOnce(new Promise((resolve) => { respond = resolve; }));
  return respond;
}

it('reconciles independent questions and document owners through promotion, late completion and remount', async () => {
  const original = providerWithInventory();
  await original.model.refresh();
  const originalA = original.model.reserve(a, attemptA.commandId, draftA)!;
  const originalB = original.model.reserve(b, attemptB.commandId)!;
  original.model.markUnknown(originalA);
  original.model.markUnknown(originalB);

  const replacement = providerWithInventory(
    { attempt: attemptA, outcome: 'unknown' },
    { attempt: attemptB, outcome: 'unknown' },
  );
  await replacement.model.refresh(draftA);
  expect(replacement.model.retainedDrafts(b.question.draftRevision)).toEqual([
    { question: a.question, text: draftA.text },
  ]);
  const signal = new AbortController().signal;
  const completeA = holdReceipt();
  const readA = reconcileListingOpenReceipt(replacement.model, bindingA, authority, signal);
  expect(replacement.model.promote(a.question, turn.ordinal)).toBe(true);
  const remounted = replacement.provider.bind({ ...scope })!;
  expect(remounted).toBe(replacement.model);
  expect(remounted.retainedDrafts(b.question.draftRevision)).toEqual([]);
  expect(remounted.read(turn)).toEqual(unknown);

  fetchTransport.mockResolvedValueOnce(missing());
  await expect(reconcileListingOpenReceipt(remounted, bindingB, authority, signal))
    .resolves.toEqual({ kind: 'unresolved' });
  completeA(positive());
  await expect(readA).resolves.toEqual({ kind: 'committed', inquiryId: inquiry, messageId: message });
  expect(remounted.read(turn)).toEqual({ outcome: 'committed', canIssue: false });
  expect(remounted.read(a)).toEqual(remounted.read(turn));
  expect(remounted.read(b)).toEqual(unknown);
  expect(original.model.read(a)).toEqual(unknown);
  expect(original.model.read(b)).toEqual(unknown);

  const messageB = uuid('08');
  fetchTransport.mockResolvedValueOnce(Response.json({ inquiry_id: inquiry, message_id: messageB }));
  await expect(reconcileListingOpenReceipt(original.model, bindingB, authority, signal))
    .resolves.toEqual({ kind: 'committed', inquiryId: inquiry, messageId: messageB });
  expect(original.model.reserve(b, uuid('09'))).toBeNull();
  expect(original.model.read(a)).toEqual(unknown);
  expect(remounted.read(b)).toEqual(unknown);
  expect(fetchTransport).toHaveBeenCalledTimes(3);

  const requests = fetchTransport.mock.calls.map(([request]) => request);
  for (const request of requests) {
    expect(new URL(request.url).pathname).toMatch(/\/inquiries\/command-receipts\/lookup$/);
    expect(new URL(request.url).search).toBe('');
    expect(request.method).toBe('POST');
    expect(request.cache).toBe('no-store');
    expect(request.redirect).toBe('error');
    expect(request.referrerPolicy).toBe('no-referrer');
    expect(request.headers.get('authorization')).toBe(`Bearer ${bearer(buyer)}`);
  }
  const targeted = { kind: 'open', listing_id: listing, command_key: attemptA.commandId, target_inquiry_id: inquiry };
  const untargeted = { kind: 'open', listing_id: listing, command_key: attemptB.commandId };
  await expect(Promise.all(requests.map((request) => request.json())))
    .resolves.toEqual([targeted, untargeted, untargeted]);
});

it.each([
  ['missing or disabled', missing, 'unresolved'],
  ['unavailable', () => new Response(null, { status: 503 }), 'unresolved'],
  ['interrupted', () => { throw new TypeError('synthetic network error'); }, 'unresolved'],
  ['malformed JSON', () => new Response('{'), 'unresolved'],
  ['malformed identifiers', () => Response.json({ inquiry_id: inquiry, message_id: 'invalid' }), 'unresolved'],
  ['missing inquiry', () => Response.json({ message_id: message }), 'unresolved'],
  ['wrong target', () => Response.json({ inquiry_id: uuid('11'), message_id: message }), 'unresolved'],
  ['unauthenticated', () => new Response(null, { status: 401 }), 'access-lost'],
  ['forbidden', () => new Response(null, { status: 403 }), 'access-lost'],
] as const)('leaves the unknown attempt locked on %s and performs one read', async (_, response, kind) => {
  const { model } = providerWithInventory({ attempt: attemptA, outcome: 'unknown' });
  await model.refresh();
  fetchTransport.mockImplementationOnce(async () => response());
  await expect(reconcileListingOpenReceipt(model, bindingA, authority, new AbortController().signal))
    .resolves.toEqual({ kind });
  expect(fetchTransport).toHaveBeenCalledOnce();
  expect(axios.post).not.toHaveBeenCalled();
  expect(model.read(a)).toEqual(unknown);
  expect(model.reserve(a, uuid('12'))).toBeNull();
});

it('keeps complete-inventory readiness separate from a positive command lookup', async () => {
  const { model, reader } = providerWithInventory({ attempt: attemptA, outcome: 'unknown' });
  await model.refresh();
  reader.mockResolvedValueOnce(unavailable);
  await model.refresh();
  await expect(reconcileListingOpenReceipt(model, bindingA, authority, new AbortController().signal))
    .resolves.toMatchObject({ kind: 'committed' });
  expect(model.read(b)).toEqual({ outcome: 'none', canIssue: false });
  expect(model.reserve(b, uuid('13'))).toBeNull();

  reader.mockResolvedValueOnce({ status: 'ready', scope, receipts: [{ attempt: attemptA, outcome: 'pending' }] });
  await model.refresh();
  expect(model.read(a)).toEqual({ outcome: 'committed', canIssue: false });
  expect(model.read(b)).toEqual({ outcome: 'none', canIssue: true });

  reader.mockResolvedValueOnce({ status: 'ready', scope, receipts: [{ attempt: attemptA, outcome: 'failed' }] });
  await model.refresh();
  expect(model.read(a)).toEqual({ outcome: 'committed', canIssue: false });
  expect(model.reserve(a, uuid('19'))).toBeNull();

  reader.mockResolvedValueOnce({ status: 'ready', scope, receipts: [{ attempt: attemptA, outcome: 'delivered' }] });
  await model.refresh();
  expect(model.read(a)).toEqual({ outcome: 'delivered', canIssue: false });
  expect(fetchTransport).toHaveBeenCalledOnce();
});

it('requires known inventory, exact attempt identity, current authority and valid selectors before reading', async () => {
  const { model } = providerWithInventory({ attempt: attemptA, outcome: 'unknown' });
  const signal = new AbortController().signal;
  await expect(reconcileListingOpenReceipt(model, bindingA, authority, signal)).resolves.toEqual({ kind: 'unresolved' });
  await model.refresh();
  const inexact: ListingOpenReceiptBinding[] = [
    { ...bindingA, scope: { ...scope, resourceId: uuid('14') } },
    { ...bindingA, scope: { ...scope, sessionGeneration: 'old' } },
    { ...bindingA, attempt: { ...attemptA, number: 2 } },
    { ...bindingA, attempt: { ...attemptA, question: { ...a.question, draftRevision: 2 } } },
    { ...bindingA, attempt: { ...attemptA, commandId: attemptB.commandId } },
    { ...bindingA, targetInquiryId: 'invalid' },
  ];
  for (const binding of inexact) {
    await expect(reconcileListingOpenReceipt(model, binding, authority, signal)).resolves.toEqual({ kind: 'unresolved' });
  }
  await expect(reconcileListingOpenReceipt(model, bindingA, { ...authority, actor: uuid('15') }, signal))
    .resolves.toEqual({ kind: 'unresolved' });
  await expect(reconcileListingOpenReceipt(model, bindingA, { ...authority, isCurrent: () => false }, signal))
    .resolves.toEqual({ kind: 'unresolved' });
  expect(fetchTransport).not.toHaveBeenCalled();
  expect(model.read(a)).toEqual(unknown);
});

it.each(['revoked grant', 'aborted', 'actor change', 'retired owner', 'superseded attempt'] as const)(
  'discards a positive response after %s',
  async (change) => {
    const { provider, model, reader } = providerWithInventory({ attempt: attemptA, outcome: 'unknown' });
    await model.refresh();
    const controller = new AbortController();
    let active = true;
    const complete = holdReceipt();
    const result = reconcileListingOpenReceipt(model, bindingA, { ...authority, isCurrent: () => active }, controller.signal);
    expect(fetchTransport).toHaveBeenCalledOnce();
    let currentModel = model;
    switch (change) {
      case 'revoked grant':
        active = false;
        break;
      case 'aborted':
        controller.abort();
        break;
      case 'actor change':
        useAuthStore.setState({ token: bearer(uuid('17')) });
        break;
      case 'retired owner':
        provider.bind(null);
        currentModel = provider.bind(scope)!;
        await currentModel.refresh();
        break;
      case 'superseded attempt':
        reader.mockResolvedValueOnce({ status: 'ready', scope, receipts: [{
          attempt: { ...attemptA, commandId: uuid('16'), number: 2 }, outcome: 'unknown',
        }] });
        await model.refresh();
        break;
    }
    complete(positive());
    await expect(result).resolves.toEqual({ kind: 'unresolved' });
    expect(currentModel.read(a)).toEqual(unknown);
    expect(fetchTransport).toHaveBeenCalledOnce();
  },
);
