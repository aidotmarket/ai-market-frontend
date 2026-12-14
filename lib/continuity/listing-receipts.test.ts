import { describe, expect, it, vi } from 'vitest';
import {
  createListingReceiptProvider,
  type ListingDeliveryReceipt,
  type ListingReceiptReader,
  type ListingReceiptScope,
} from './listing-receipts';

const scope: ListingReceiptScope = {
  kind: 'listing',
  visitId: 'visit',
  generation: 'generation',
  flowId: 'flow',
  destination: '/listings/synthetic',
  resourceId: 'listing',
  sellerId: 'seller',
  accountId: 'buyer',
  sessionGeneration: 'session-generation',
};

const a = { kind: 'draft', question: { id: 'a', draftRevision: 1 } } as const;
const b = { kind: 'draft', question: { id: 'b', draftRevision: 2 } } as const;
const turn = { kind: 'turn', ordinal: 1 } as const;
const targets = {
  a: { selection: a, text: 'Original synthetic question' },
  b: { selection: b, text: 'Second synthetic question' },
  turn: { selection: turn, text: 'Original synthetic question' },
};
const ready = (...receipts: ListingDeliveryReceipt[]) => ({ status: 'ready', scope, receipts }) as const;
const unavailable = { status: 'unavailable' } as const;

function setup() {
  const reader = vi.fn<ListingReceiptReader>().mockResolvedValue(ready());
  const provider = createListingReceiptProvider(reader);
  const model = provider.bind(scope)!;
  return { reader, provider, model };
}

describe('listing receipt provider', () => {
  it('reserves once on explicit action and keeps each exact question across selection and remounts', async () => {
    const { reader, provider, model } = setup();
    expect(model.reserve(targets.a, 'a-1')).toBeNull();
    expect(reader).not.toHaveBeenCalled();
    await model.refresh();
    expect(model.read(a)).toEqual({ outcome: 'none', canIssue: true });
    const attempt = model.reserve(targets.a, 'a-1')!;
    expect(attempt).toEqual({ question: a.question, number: 1, commandId: 'a-1' });
    expect(model.reserve(targets.a, 'duplicate')).toBeNull();
    expect(model.reserve(targets.b, 'a-1')).toBeNull();
    const other = model.reserve(targets.b, 'b-1')!;
    const edit = { ...a, question: { ...a.question, draftRevision: 3 } };
    expect(model.read(edit)).toEqual({ outcome: 'none', canIssue: true });

    reader.mockResolvedValue(ready({ attempt: other, outcome: 'held' }));
    await model.refresh();
    expect(provider.bind({ ...scope })).toBe(model);
    expect(model.read(b)).toEqual({ outcome: 'held', canIssue: true });
    expect(model.read(a)).toEqual({ outcome: 'pending', canIssue: false });
    expect(model.reserve(targets.a, 'duplicate')).toBeNull();
  });

  it('keeps the same lock through Ask allAI promotion, a lost acknowledgement and late delivery', async () => {
    const { reader, model } = setup();
    await model.refresh();
    const attempt = model.reserve(targets.a, 'a-1')!;
    expect(model.retainedDrafts(a.question.draftRevision)).toEqual([]);
    expect(model.retainedDrafts(b.question.draftRevision)).toEqual([{ question: a.question, text: targets.a.text }]);
    expect(model.promote(a.question, turn.ordinal)).toBe(true);
    expect(model.retainedDrafts(b.question.draftRevision)).toEqual([]);
    expect(model.promote(b.question, turn.ordinal)).toBe(false);
    expect(model.promote(a.question, 2)).toBe(false);
    expect(model.read(turn)).toEqual({ outcome: 'pending', canIssue: false });
    expect(model.reserve(targets.turn, 'duplicate')).toBeNull();
    reader.mockResolvedValue(ready({ attempt, outcome: 'pending' }));
    await model.refresh();
    model.markUnknown(attempt);
    expect(model.read(turn)).toEqual({ outcome: 'unknown', canIssue: false });
    reader.mockResolvedValue(ready({ attempt, outcome: 'delivered' }));
    await model.refresh();
    model.markUnknown(attempt);
    expect(model.read(turn)).toEqual({ outcome: 'delivered', canIssue: false });
    expect(model.read(a)).toEqual(model.read(turn));
    expect(model.read(b)).toEqual({ outcome: 'none', canIssue: true });
  });

  it.each(['pending', 'unknown'] as const)('restores a %s history receipt and retains its lock through other reports', async (outcome) => {
    const { reader, model } = setup();
    const attempt = { question: a.question, number: 2, commandId: 'a-2' };
    reader.mockResolvedValueOnce(ready({ attempt, outcome, turnOrdinal: turn.ordinal }));
    await model.refresh();
    const other = model.reserve(targets.b, 'b-1')!;
    reader.mockResolvedValue(ready({ attempt: other, outcome: 'delivered' }));
    await model.refresh();
    expect(model.read(b)).toEqual({ outcome: 'delivered', canIssue: false });
    expect(model.read(turn)).toEqual({ outcome, canIssue: false });
    expect(model.reserve(targets.turn, 'duplicate')).toBeNull();
    reader.mockResolvedValue(ready({ attempt, outcome: 'delivered' }));
    await model.refresh();
    expect(model.read(turn)).toEqual({ outcome: 'delivered', canIssue: false });
  });

  it('ignores a late result for an older attempt after a fresh explicit reservation', async () => {
    const { reader, model } = setup();
    await model.refresh();
    const first = model.reserve(targets.a, 'a-1')!;
    reader.mockResolvedValue(ready({ attempt: first, outcome: 'failed' }));
    await model.refresh();
    expect(model.read(a)).toEqual({ outcome: 'failed', canIssue: true });
    expect(model.reserve(targets.a, 'a-1')).toBeNull();
    const second = model.reserve(targets.a, 'a-2')!;
    expect(second.number).toBe(2);

    let resolveOld!: (result: ReturnType<typeof ready>) => void;
    reader.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const oldRead = model.refresh();
    reader.mockResolvedValue(ready({ attempt: second, outcome: 'unknown' }));
    await model.refresh();
    resolveOld(ready({ attempt: first, outcome: 'delivered' }));
    await oldRead;
    model.markUnknown(first);
    expect(model.read(a)).toEqual({ outcome: 'unknown', canIssue: false });
    reader.mockResolvedValue(ready({ attempt: second, outcome: 'delivered' }));
    await model.refresh();
    expect(model.read(a)).toEqual({ outcome: 'delivered', canIssue: false });
  });

  it('fails closed on unavailable, rejected or foreign readback, including on a replacement owner', async () => {
    const { reader, model } = setup();
    await model.refresh();
    const attempt = model.reserve(targets.a, 'a-1')!;
    const replacement = createListingReceiptProvider(reader).bind(scope)!;
    reader.mockResolvedValueOnce(unavailable);
    await replacement.refresh();
    reader.mockRejectedValueOnce(new Error('synthetic read failure'));
    await replacement.refresh();
    reader.mockResolvedValueOnce({ ...ready({ attempt, outcome: 'delivered' }), scope: { ...scope, sellerId: 'other' } });
    await replacement.refresh();
    expect(replacement.read(a)).toEqual({ outcome: 'none', canIssue: false });
    expect(replacement.reserve(targets.a, 'duplicate')).toBeNull();

    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'unknown' }));
    await replacement.refresh();
    reader.mockResolvedValueOnce(unavailable);
    await replacement.refresh();
    expect(replacement.read(a)).toEqual({ outcome: 'unknown', canIssue: false });
    expect(replacement.reserve(targets.b, 'b-1')).toBeNull();
  });

  it('keeps issuance locked when an earlier successful read finishes after a newer unavailable read', async () => {
    const { reader, model } = setup();
    let resolveOld!: (result: ReturnType<typeof ready>) => void;
    reader.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const oldRead = model.refresh();
    reader.mockResolvedValueOnce(unavailable);
    await model.refresh();
    resolveOld(ready());
    await oldRead;
    expect(model.reserve(targets.a, 'a-1')).toBeNull();
  });

  it('retires scope evidence and fences out in-flight reads even on A → B → A', async () => {
    const { reader, provider, model } = setup();
    const listener = vi.fn();
    model.subscribe(listener);
    await model.refresh();
    const attempt = model.reserve(targets.a, 'a-1')!;
    model.promote(a.question, turn.ordinal);
    model.reserve(targets.b, 'b-1');
    const laterDraftRevision = b.question.draftRevision + 1;
    expect(model.retainedDrafts(laterDraftRevision)).toEqual([{ question: b.question, text: targets.b.text }]);
    let resolveOld!: (result: ReturnType<typeof ready>) => void;
    reader.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const oldRead = model.refresh();

    const other = provider.bind({ ...scope, sessionGeneration: 'changed', accountId: 'other' })!;
    const rebound = provider.bind(scope)!;
    const calls = listener.mock.calls.length;
    resolveOld(ready({ attempt, outcome: 'delivered', turnOrdinal: turn.ordinal }));
    await oldRead;
    expect(listener).toHaveBeenCalledTimes(calls);
    for (const binding of [model, other, rebound]) {
      expect(binding.read(turn)).toEqual({ outcome: 'none', canIssue: false });
      expect(binding.reserve(targets.a, 'duplicate')).toBeNull();
      expect(binding.retainedDrafts(laterDraftRevision)).toEqual([]);
    }
    await rebound.refresh();
    expect(rebound.read(a)).toEqual({ outcome: 'none', canIssue: true });
    expect(provider.bind(null)).toBeNull();
    expect(rebound.read(a)).toEqual({ outcome: 'none', canIssue: false });
  });
});
