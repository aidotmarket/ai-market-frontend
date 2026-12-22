import { describe, expect, it } from 'vitest';
import { prepareListingHistoryTransfer } from './listing-history-transfer';
import { applyAction, initialSnapshot, interruptOnRestore, type Action, type Snapshot } from './state';

const scope = {
  kind: 'listing',
  resourceId: '00000000-0000-4000-8000-000000000001',
  flowId: '00000000-0000-4000-8000-000000000002',
} as const;
const accountId = '00000000-0000-4000-8000-000000000003';
const otherId = '00000000-0000-4000-8000-000000000004';
const question = '  ¿Cafe\u0301?\t中文 🧪\n';
const answer = '\n  答案 🍀\tSí.  ';
const draft = '  independent draft\n';

function listing(state: Snapshot | undefined): Snapshot<'listing'> {
  if (state?.kind !== 'listing') throw new Error('Expected an accepted listing snapshot');
  return state;
}

function act(state: Snapshot<'listing'>, ...actions: Action[]) {
  return actions.reduce((snapshot, action) => listing(applyAction(snapshot, action)), state);
}

function anonymous() {
  return { ...listing(initialSnapshot('listing')), accountId: null };
}

function begin(state: Snapshot<'listing'>, text: string) {
  return act(state, { type: 'edit-question', question: text }, { type: 'begin-turn', protectUntilTerminal: true });
}

function expected(revision: number, turn_count: number) {
  return { listingId: scope.resourceId, accountId, extent: { flow_id: scope.flowId, revision, turn_count } };
}

const outcomes = [
  'no_matches', 'retrieval_unavailable', 'answer_unverified', 'surface_disabled', 'rate_limited', 'unsupported_language',
] as const;

describe('prepareListingHistoryTransfer', () => {
  it('projects every terminal outcome from state actions in exact order and preserves raw text', () => {
    let snapshot = act(begin(anonymous(), question),
      { type: 'finish-turn', ordinal: 1, privateReply: true, result: { kind: 'answered', answer } });
    for (const [index, outcome] of outcomes.entries()) {
      snapshot = act(begin(snapshot, outcome),
        { type: 'finish-turn', ordinal: index + 2, result: { kind: 'fallback', outcome } });
    }
    snapshot = act(begin(snapshot, 'request failed'),
      { type: 'finish-turn', ordinal: 8, result: { kind: 'failed' } });
    snapshot = act(begin(snapshot, 'oversize refusal'),
      { type: 'finish-turn', ordinal: 9, result: { kind: 'fallback', outcome: 'message_too_long' } });
    snapshot = act(begin(snapshot, 'explicit interruption'), { type: 'interrupt-turn', ordinal: 10 });
    const pending = begin(snapshot, '  恢复\n  ');
    const restored = listing(interruptOnRestore(pending));
    const bound = act(restored, { type: 'bind-listing', accountId });
    const recovered = act(bound, { type: 'recover-question', ordinal: 11, draftRevision: bound.draftRevision });
    expect(recovered.draft.question).toBe('  恢复\n  ');
    const current = act(recovered, { type: 'edit-question', question: draft });

    const transfer = prepareListingHistoryTransfer(current, scope, expected(35, 11));
    expect(transfer).toStrictEqual({
      status: 'ready',
      history: {
        flow_id: scope.flowId, revision: 35, turns: [
          { ordinal: 0, question, outcome: 'answer', answer },
          ...outcomes.map((outcome, index) => ({ ordinal: index + 1, question: outcome, outcome, answer: null })),
          { ordinal: 7, question: 'request failed', outcome: 'failed', answer: null },
          { ordinal: 8, question: 'oversize refusal', outcome: 'failed', answer: null },
          { ordinal: 9, question: 'explicit interruption', outcome: 'interrupted', answer: null },
          { ordinal: 10, question: '  恢复\n  ', outcome: 'interrupted', answer: null },
        ],
      },
    });
    expect(current.draft.question).toBe(draft);
    expect(pending.turns.at(-1)?.result.kind).toBe('pending');
    expect(prepareListingHistoryTransfer(current, scope, expected(35, 11))).toStrictEqual(transfer);
  });

  it('distinguishes a valid draft-only inquiry from incomplete history', () => {
    const snapshot = act(anonymous(), { type: 'edit-question', question: draft }, { type: 'bind-listing', accountId });
    expect(prepareListingHistoryTransfer(snapshot, scope, expected(2, 0))).toStrictEqual({ status: 'empty' });
    expect(prepareListingHistoryTransfer(snapshot, scope, expected(2, 1))).toStrictEqual({ status: 'invalid' });
  });

  it('requires exact independently supplied scope, binding, revision and extent', () => {
    const pending = begin(anonymous(), question);
    const anonymousHistory = act(pending, { type: 'interrupt-turn', ordinal: 1 });
    const snapshot = act(anonymousHistory, { type: 'bind-listing', accountId });
    const authorized = expected(4, 1);
    for (const decision of [
      { ...authorized, listingId: otherId },
      { ...authorized, accountId: otherId },
      { ...authorized, extent: { ...authorized.extent, flow_id: otherId } },
      { ...authorized, extent: { ...authorized.extent, revision: 3 } },
      { ...authorized, extent: { ...authorized.extent, revision: 5 } },
      expected(4, 0), expected(4, 2), expected(4, -1), expected(4, 1.5),
    ]) {
      expect(prepareListingHistoryTransfer(snapshot, scope, decision)).toStrictEqual({ status: 'invalid' });
    }
    expect(prepareListingHistoryTransfer(anonymousHistory, scope, expected(3, 1))).toStrictEqual({ status: 'invalid' });
    expect(prepareListingHistoryTransfer({ ...snapshot, accountId: undefined }, scope, authorized))
      .toStrictEqual({ status: 'invalid' });
    const badScope = { ...scope, flowId: 'not-a-uuid' };
    expect(prepareListingHistoryTransfer(snapshot, badScope, {
      ...authorized, extent: { ...authorized.extent, flow_id: badScope.flowId },
    })).toStrictEqual({ status: 'invalid' });
  });

  it('rejects live pending turns while accepting the restored interruption at that revision', () => {
    const pending = begin(act(anonymous(), { type: 'bind-listing', accountId }), question);
    expect(prepareListingHistoryTransfer(pending, scope, expected(3, 1))).toStrictEqual({ status: 'invalid' });
    expect(prepareListingHistoryTransfer(interruptOnRestore(pending), scope, expected(3, 1))).toStrictEqual({
      status: 'ready', history: {
        flow_id: scope.flowId, revision: 3, turns: [{ ordinal: 0, question, outcome: 'interrupted', answer: null }],
      },
    });
  });

  it('rejects malformed, unordered and sparse snapshots without emitting partial history', () => {
    const first = act(begin(anonymous(), question),
      { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer } });
    const snapshot = act(begin(first, 'second'),
      { type: 'finish-turn', ordinal: 2, result: { kind: 'failed' } },
      { type: 'bind-listing', accountId });
    const [answered, failed] = snapshot.turns;
    const sparse = [...snapshot.turns];
    delete sparse[1];
    for (const turns of [
      [failed, answered], [answered, { ...failed, ordinal: 1 }], [answered, { ...failed, ordinal: 3 }], sparse,
      [answered, { ...failed, question: '' }], [answered, { ...failed, question: 'bad\0text' }],
      [answered, { ...failed, result: { kind: 'fallback', outcome: 'unknown' } }],
      [answered, { ...failed, result: { kind: 'failed', answer } }],
      [{ ...answered, result: { kind: 'answered' } }, failed],
      [{ ...answered, result: { kind: 'answered', answer: 'bad\0text' } }, failed],
      [{ ...answered, result: { kind: 'answered', answer: 'bad\uD800text' } }, failed],
    ]) {
      expect(prepareListingHistoryTransfer({ ...snapshot, turns }, scope, expected(7, 2)))
        .toStrictEqual({ status: 'invalid' });
    }
    for (const malformed of [null, initialSnapshot('respond'), { ...snapshot, draftRevision: 8 }]) {
      expect(prepareListingHistoryTransfer(malformed, scope, expected(7, 2))).toStrictEqual({ status: 'invalid' });
    }
  });
});
