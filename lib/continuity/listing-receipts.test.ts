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
const restoredA = { kind: 'retained', question: a.question } as const;
const draftA = { scope, question: a.question, text: '  ¿Incluye etiquetas? 資料  ' };
const draftB = { scope, question: b.question, text: 'Can I see the schema?' };
const turn = { kind: 'turn', ordinal: 1 } as const;
const ready = (...receipts: ListingDeliveryReceipt[]) => ({ status: 'ready', scope, receipts }) as const;
const unavailable = { status: 'unavailable' } as const;
const checkpoint = { scope, credential: 'synthetic-credential', owner: 1, accountId: scope.accountId,
  sessionGeneration: scope.sessionGeneration };

function setup() {
  const reader = vi.fn<ListingReceiptReader>().mockResolvedValue(ready());
  const provider = createListingReceiptProvider(reader);
  const model = provider.bind(scope)!;
  expect(model.verifyCheckpoint(checkpoint, scope)).toBe(true);
  return { reader, provider, model };
}

describe('listing receipt provider', () => {
  it('reserves once on explicit action and keeps each exact question across selection and remounts', async () => {
    const { reader, provider, model } = setup();
    expect(model.reserve(a, 'a-1')).toBeNull();
    expect(reader).not.toHaveBeenCalled();
    await model.refresh();
    expect(model.read(a)).toEqual({ outcome: 'none', canIssue: true });
    const attempt = model.reserve(a, 'a-1')!;
    expect(attempt).toEqual({ question: a.question, number: 1, commandId: 'a-1' });
    expect(model.reserve(a, 'duplicate')).toBeNull();
    expect(model.reserve(b, 'a-1')).toBeNull();
    const other = model.reserve(b, 'b-1')!;
    const edit = { ...a, question: { ...a.question, draftRevision: 3 } };
    expect(model.read(edit)).toEqual({ outcome: 'none', canIssue: true });

    reader.mockResolvedValue(ready({ attempt: other, outcome: 'held' }));
    await model.refresh();
    expect(provider.bind({ ...scope })).toBe(model);
    expect(model.read(b)).toEqual({ outcome: 'held', canIssue: true });
    expect(model.read(a)).toEqual({ outcome: 'pending', canIssue: false });
    expect(model.reserve(a, 'duplicate')).toBeNull();
  });

  it('keeps the same lock through Ask allAI promotion, a lost acknowledgement and late delivery', async () => {
    const { reader, model } = setup();
    await model.refresh();
    const attempt = model.reserve(a, 'a-1')!;
    expect(model.promote(a.question, turn.ordinal, checkpoint)).toBe(true);
    expect(model.promote(b.question, turn.ordinal, checkpoint)).toBe(false);
    expect(model.promote(a.question, 2, checkpoint)).toBe(false);
    expect(model.read(turn)).toEqual({ outcome: 'pending', canIssue: false });
    expect(model.reserve(turn, 'duplicate')).toBeNull();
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
    const other = model.reserve(b, 'b-1')!;
    reader.mockResolvedValue(ready({ attempt: other, outcome: 'delivered' }));
    await model.refresh();
    expect(model.read(b)).toEqual({ outcome: 'delivered', canIssue: false });
    expect(model.read(turn)).toEqual({ outcome, canIssue: false });
    expect(model.reserve(turn, 'duplicate')).toBeNull();
    reader.mockResolvedValue(ready({ attempt, outcome: 'delivered' }));
    await model.refresh();
    expect(model.read(turn)).toEqual({ outcome: 'delivered', canIssue: false });
  });

  it('reserves an unlinked turn only when prior draft receipts can be ruled out', async () => {
    const { reader, model } = setup();
    const attempt = { question: a.question, number: 1, commandId: 'original-issue' };
    const ambiguous = { ...turn, draftRevisions: { minimum: 1, maximum: 3 } };
    const independent = { kind: 'turn', ordinal: 2, draftRevisions: { minimum: 3, maximum: 5 } } as const;
    reader.mockResolvedValue(ready({ attempt, outcome: 'delivered' }));
    await model.refresh();

    expect(model.read(ambiguous)).toEqual({ outcome: 'none', canIssue: false });
    expect(model.reserve(ambiguous, 'duplicate')).toBeNull();
    expect(model.promote(a.question, turn.ordinal, checkpoint, { ...scope, sellerId: 'other-seller' })).toBe(false);
    expect(model.reserve(independent, attempt.commandId)).toBeNull();
    expect(model.turnAssociation(independent.ordinal, independent.draftRevisions)).toBe('unlinked');
    const fresh = model.reserve(independent, 'independent-issue');
    expect(fresh?.question).toEqual({ id: 'turn:2', draftRevision: 0 });
    expect(model.read(independent)).toEqual({ outcome: 'pending', canIssue: false });

    reader.mockResolvedValue(ready({ attempt, turnOrdinal: turn.ordinal, outcome: 'delivered' }));
    await model.refresh();
    expect(model.read(ambiguous)).toEqual({ outcome: 'delivered', canIssue: false });
    expect(model.reserve(ambiguous, 'duplicate')).toBeNull();
  });

  it.each([
    ['pending', 'reader'], ['unknown', 'reader'],
    ['pending', 'model'], ['unknown', 'model'],
  ] as const)('restores a %s direct receipt through temporary %s withdrawal and remount', async (outcome, dependency) => {
    const { reader, provider, model } = setup();
    const attempt = { question: a.question, number: 2, commandId: 'a-2' };
    expect(model.read(a)).toEqual({ outcome: 'none', canIssue: false });
    reader.mockResolvedValueOnce(ready({ attempt, outcome }));
    await model.refresh(draftA);
    expect(model.read(a)).toEqual({ outcome, canIssue: false });
    expect(model.retainedDrafts(a.question.draftRevision)).toEqual([]);

    // The edit replaces the caller's checkpoint draft during the withdrawal.
    // With no model reference, the caller makes no receipt operation at all.
    if (dependency === 'reader') {
      reader.mockResolvedValueOnce(unavailable);
      await model.refresh();
    }
    const editedDraft = draftB;

    const remounted = provider.bind({ ...scope })!;
    expect(remounted).toBe(model);
    await remounted.refresh(editedDraft);
    const drafts = remounted.retainedDrafts(editedDraft.question.draftRevision);
    expect(drafts).toEqual([{ question: a.question, text: draftA.text }]);
    const selected = { kind: 'retained', question: drafts[0].question } as const;
    expect(remounted.read(selected)).toEqual({ outcome, canIssue: false });
    expect(remounted.reserve(selected, 'duplicate')).toBeNull();
    expect(remounted.read(b)).toEqual({ outcome: 'none', canIssue: true });

    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'delivered' }));
    await remounted.refresh();
    const afterDelivery = provider.bind(scope)!;
    expect(afterDelivery.retainedDrafts(editedDraft.question.draftRevision)).toEqual(drafts);
    expect(afterDelivery.read(selected)).toEqual({ outcome: 'delivered', canIssue: false });
    expect(afterDelivery.reserve(selected, 'duplicate')).toBeNull();
    expect(afterDelivery.read(b)).toEqual({ outcome: 'none', canIssue: true });
  });

  it('retains the exact reserved text through readback and drops its separate entry on promotion', async () => {
    const { reader, model } = setup();
    await model.refresh();
    expect(model.reserve(a, 'a-1', draftB)).toBeNull();
    const mutableQuestion: { id: string; draftRevision: number } = { ...a.question };
    const draft = { ...draftA, question: mutableQuestion };
    const attempt = model.reserve(a, 'a-1', draft)!;
    draft.text = draftB.text;
    draft.question.draftRevision = b.question.draftRevision;
    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'unknown' }));
    await model.refresh({ ...draftA, text: draftB.text });
    expect(model.retainedDrafts(b.question.draftRevision)).toEqual([{ question: a.question, text: draftA.text }]);
    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'held' }));
    await model.refresh();
    expect(model.read(restoredA)).toEqual({ outcome: 'held', canIssue: false });
    expect(model.reserve(restoredA, 'a-2')).toBeNull();
    expect(model.promote(a.question, turn.ordinal, checkpoint)).toBe(true);
    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'held' }));
    await model.refresh(draftA);
    expect(model.retainedDrafts(b.question.draftRevision)).toEqual([]);
    expect(model.read(restoredA)).toEqual({ outcome: 'none', canIssue: false });
    expect(model.read(turn)).toEqual({ outcome: 'held', canIssue: true });
  });

  it('requires matching unresolved evidence and deduplicates authoritative history promotion', async () => {
    const { reader, model } = setup();
    const attempt = { question: a.question, number: 1, commandId: 'a-1' };
    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'unknown' }));
    await model.refresh({ ...draftA, question: { ...a.question, draftRevision: 2 } });
    await model.refresh(draftA); // Omission still locks A.
    expect(model.retainedDrafts(3)).toEqual([]);
    expect(model.read(a)).toEqual({ outcome: 'unknown', canIssue: false });

    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'pending' }));
    await model.refresh(draftA);
    expect(model.retainedDrafts(3)).toEqual([{ question: a.question, text: draftA.text }]);
    expect(model.read(restoredA)).toEqual({ outcome: 'unknown', canIssue: false });

    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'unknown', turnOrdinal: turn.ordinal }));
    await model.refresh(draftA);
    expect(model.retainedDrafts(3)).toEqual([]);
    expect(model.read(turn)).toEqual({ outcome: 'unknown', canIssue: false });

    const other = { question: b.question, number: 1, commandId: 'b-1' };
    reader.mockResolvedValueOnce(ready({ attempt: other, outcome: 'delivered' }));
    await model.refresh(draftB);
    expect(model.retainedDrafts(3)).toEqual([]);
  });

  it.each([
    ['listing', { ...scope, resourceId: 'other-listing' }],
    ['visitor', { ...scope, visitId: 'other-visit' }],
  ] as const)('retires direct text and rejects the old %s draft in a replacement binding', async (_, nextScope) => {
    const { reader, provider, model } = setup();
    await model.refresh();
    const attempt = model.reserve(a, 'a-1', draftA)!;
    expect(model.retainedDrafts(2)).toHaveLength(1);
    let resolveOld!: (result: ReturnType<typeof ready>) => void;
    reader.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
    const oldRead = model.refresh(draftA);

    const replacement = provider.bind(nextScope)!;
    expect(model.retainedDrafts(2)).toEqual([]);
    // Even matching question identity in the new scope cannot carry old text.
    reader.mockResolvedValueOnce({ ...ready({ attempt, outcome: 'pending' }), scope: nextScope });
    await replacement.refresh(draftA);
    resolveOld(ready({ attempt, outcome: 'unknown' }));
    await oldRead;
    expect(model.retainedDrafts(2)).toEqual([]);
    expect(replacement.retainedDrafts(2)).toEqual([]);
    expect(replacement.read(a)).toEqual({ outcome: 'pending', canIssue: false });
    expect(replacement.reserve(b, 'b-1', draftB)).toBeNull();
  });

  it('ignores a late result for an older attempt after a fresh explicit reservation', async () => {
    const { reader, model } = setup();
    await model.refresh();
    const first = model.reserve(a, 'a-1')!;
    reader.mockResolvedValue(ready({ attempt: first, outcome: 'failed' }));
    await model.refresh();
    expect(model.read(a)).toEqual({ outcome: 'failed', canIssue: true });
    expect(model.reserve(a, 'a-1')).toBeNull();
    const second = model.reserve(a, 'a-2')!;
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
    const attempt = model.reserve(a, 'a-1')!;
    const replacement = createListingReceiptProvider(reader).bind(scope)!;
    reader.mockResolvedValueOnce(unavailable);
    await replacement.refresh();
    reader.mockRejectedValueOnce(new Error('synthetic read failure'));
    await replacement.refresh();
    reader.mockResolvedValueOnce({ ...ready({ attempt, outcome: 'delivered' }), scope: { ...scope, sellerId: 'other' } });
    await replacement.refresh();
    expect(replacement.read(a)).toEqual({ outcome: 'none', canIssue: false });
    expect(replacement.reserve(a, 'duplicate')).toBeNull();

    reader.mockResolvedValueOnce(ready({ attempt, outcome: 'unknown' }));
    await replacement.refresh();
    reader.mockResolvedValueOnce(unavailable);
    await replacement.refresh();
    expect(replacement.read(a)).toEqual({ outcome: 'unknown', canIssue: false });
    expect(replacement.reserve(b, 'b-1')).toBeNull();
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
    expect(model.reserve(a, 'a-1')).toBeNull();
  });

  it('retires scope evidence and fences out in-flight reads even on A → B → A', async () => {
    const { reader, provider, model } = setup();
    const listener = vi.fn();
    model.subscribe(listener);
    await model.refresh();
    const attempt = model.reserve(a, 'a-1')!;
    model.promote(a.question, turn.ordinal, checkpoint);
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
      expect(binding.reserve(a, 'duplicate')).toBeNull();
      expect(binding.promote(a.question, turn.ordinal, checkpoint)).toBe(false);
    }
    await rebound.refresh();
    expect(rebound.read(a)).toEqual({ outcome: 'none', canIssue: true });
    expect(provider.bind(null)).toBeNull();
    expect(rebound.read(a)).toEqual({ outcome: 'none', canIssue: false });
  });

  it('only promotes through the verified checkpoint and receipt scope', () => {
    const { model } = setup();
    const wrongSeller = { ...scope, sellerId: 'other-seller' };
    const wrongCheckpoints = [
      { ...checkpoint, credential: 'other-credential' },
      { ...checkpoint, owner: 2 },
      { ...checkpoint, accountId: null },
      { ...checkpoint, sessionGeneration: 'old-session' },
      { ...checkpoint, scope: { ...scope, flowId: 'other-flow' } },
    ];
    for (const wrong of wrongCheckpoints) {
      expect(model.verifyCheckpoint(wrong, scope)).toBe(false);
      expect(model.promote(a.question, turn.ordinal, wrong)).toBe(false);
    }
    expect(model.verifyCheckpoint(checkpoint, wrongSeller)).toBe(false);
    expect(model.promote(a.question, turn.ordinal, checkpoint, wrongSeller)).toBe(false);
    expect(model.turnAssociation(turn.ordinal)).toBe('unresolved');
    expect(model.promote(a.question, turn.ordinal, checkpoint)).toBe(true);
    expect(model.turnAssociation(turn.ordinal)).toBe('linked');
  });
});
