import { describe, expect, it, vi } from 'vitest';
import {
  clearRetiredCheckpoint, MAX_CHECKPOINT_BYTES, openCheckpoint, readRestoreCredential, type FlowScope,
} from './checkpoint';
import { openListingCheckpoint } from './listing';
import type { Action } from './state';

const startedAt = 18_000_000;
const hour = 3_600_000;
const credential = '7a'.repeat(32);
const key = new Uint8Array(32).fill(45);
const listing: FlowScope = {
  kind: 'listing', resourceId: '012-listing', destination: '/listings/synthetic-listing',
  flowId: 'listing-flow', visitId: 'visit', generation: 'visit-generation',
};
const respond: FlowScope = {
  kind: 'respond', resourceId: '12345678-1234-1234-1234-123456789abc',
  destination: '/requests/12345678-1234-1234-1234-123456789abc',
  flowId: 'respond-flow', visitId: 'visit', generation: 'visit-generation',
};
const response: Action = {
  type: 'edit-response',
  draft: { proposal: '  中文\nEspaña\t', proposedPrice: '0.', timeline: '  到期  ', open: true },
};
const question: Action = { type: 'edit-question', question: '  synthetic question 🧪\n' };

function fixture(scope: FlowScope) {
  let now = startedAt;
  const entries = new Map<string, string>();
  const storage = {
    getItem: vi.fn((slot: string) => entries.get(slot) ?? null),
    setItem: vi.fn((slot: string, value: string) => { entries.set(slot, value); }),
    removeItem: vi.fn((slot: string) => { entries.delete(slot); }),
  };
  const grant = {
    status: 'active' as const, scope, credential, accountId: null as string | null, sessionGeneration: 'session',
    startedAt, expiresAt: startedAt + hour, minimumRevision: 0,
  };
  const authorization = vi.fn<Parameters<typeof openCheckpoint>[0]['authorization']>(() => grant);
  const options = { storage, scope, authorization, now: () => now };
  return {
    entries, storage, grant, authorization, options,
    setTime: (time: number) => { now = time; },
    open: (mode: 'start' | 'restore' = 'start') => openCheckpoint(options, mode, credential, key),
  };
}

function ready(result: ReturnType<typeof openCheckpoint>) {
  expect(result.status).toBe('ready');
  if (result.status !== 'ready') throw new Error(result.status);
  return result.checkpoint;
}

function accept(checkpoint: ReturnType<typeof ready>, action: Action) {
  const result = checkpoint.accept(action);
  expect(result.status).toBe('accepted');
  if (result.status !== 'accepted') throw new Error(result.status);
  return result.snapshot;
}

function read(checkpoint: ReturnType<typeof ready>) {
  const result = checkpoint.read();
  expect(result).toMatchObject({ status: 'active', automaticSend: 'disarmed' });
  if (result.status !== 'active') throw new Error(result.status);
  return result.snapshot;
}

describe('sealed continuity checkpoint', () => {
  it('withholds readback and stops a mutation when the clock loses authority during storage access', () => {
    const f = fixture(listing);
    const cp = ready(f.open());
    const saved = accept(cp, question);
    cp.release();
    let current: number | undefined = startedAt;
    const live = ready(openCheckpoint({ ...f.options, authorizationTime: () => current }, 'restore', credential, key));
    const get = f.storage.getItem.getMockImplementation()!;
    const failClockOnRead = (slot: string) => {
      current = undefined;
      return get(slot);
    };
    f.storage.getItem.mockImplementationOnce(failClockOnRead);
    expect(live.read()).toEqual({ status: 'unavailable' });
    expect(f.storage.removeItem).not.toHaveBeenCalled();
    current = startedAt;
    f.storage.getItem.mockImplementationOnce(failClockOnRead);
    expect(live.accept({ type: 'edit-question', question: 'Unconfirmed edit' })).toEqual({ status: 'unavailable' });
    expect(f.storage.setItem).toHaveBeenCalledTimes(2);
    current = startedAt;
    expect(read(live)).toEqual(saved);
    live.release();
  });

  it.each([
    { turn: 'pending', revision: 2, result: { kind: 'interrupted' } },
    { turn: 'completed', revision: 3, result: { kind: 'answered', answer: '完成' } },
  ] as const)('restores the exact anonymous listing snapshot for a $turn turn', ({ revision, result }) => {
    const f = fixture(listing);
    const cp = ready(f.open());
    accept(cp, { type: 'edit-question', question: '保留这条问题' });
    accept(cp, { type: 'begin-turn' });
    if (result.kind === 'answered') {
      accept(cp, { type: 'finish-turn', ordinal: 1, result });
    }

    expect(ready(f.open('restore')).read()).toEqual({
      status: 'active', automaticSend: 'disarmed',
      snapshot: {
        kind: 'listing', accountId: null, revision, draftRevision: 2, draft: { question: '' },
        turns: [{ ordinal: 1, question: '保留这条问题', result }],
      },
    });
  });

  it.each(['retrieving ciphertext', 'copying the projection'] as const)(
    'withholds interrupted listing readback when the opening binding is lost while %s', phase => {
      const f = fixture(listing);
      const writer = ready(f.open());
      accept(writer, question);
      const pending = accept(writer, { type: 'begin-turn' });
      writer.release();
      const sealed = [...f.entries];
      const admission = {
        options: { ...f.options, scope: listing }, operation: 'restore' as const, credential, key,
        authOwner: 0, streamQuestion: vi.fn(),
      };
      let bindingCurrent = true;
      const clone = globalThis.structuredClone;
      const copy = vi.spyOn(globalThis, 'structuredClone');
      if (phase === 'retrieving ciphertext') {
        const get = f.storage.getItem.getMockImplementation()!;
        f.storage.getItem.mockImplementationOnce(get).mockImplementationOnce(slot => {
          bindingCurrent = false;
          return get(slot);
        });
      } else {
        copy.mockImplementationOnce(value => {
          bindingCurrent = false;
          return clone(value);
        });
      }
      const opened = openListingCheckpoint(admission, null, () => bindingCurrent);
      const copies = copy.mock.calls.length;
      copy.mockRestore();
      expect(opened).toBeNull();
      if (phase === 'retrieving ciphertext') expect(copies).toBe(0);

      bindingCurrent = true;
      const recovered = openListingCheckpoint(admission, null, () => bindingCurrent);
      expect(recovered?.snapshot).toEqual({
        ...pending, turns: [{ ordinal: 1, question: question.question, result: { kind: 'interrupted' } }],
      });
      expect(recovered?.checkpoint.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed' });
      expect([...f.entries]).toEqual(sealed);
      expect(f.storage.setItem).toHaveBeenCalledTimes(3);
      expect(f.storage.removeItem).not.toHaveBeenCalled();
      expect(admission.streamQuestion).not.toHaveBeenCalled();
    },
  );

  it('restores every terminal outcome, order and the latest draft synchronously', () => {
    const f = fixture(listing);
    const cp = ready(f.open());
    accept(cp, question);
    accept(cp, { type: 'begin-turn' });
    const answer = accept(cp, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: '答复\n😊' } });
    expect(read(ready(f.open('restore')))).toEqual(answer);
    accept(cp, { type: 'edit-question', question: 'second' });
    accept(cp, { type: 'begin-turn' });
    accept(cp, { type: 'finish-turn', ordinal: 2, result: { kind: 'failed' } });
    accept(cp, { type: 'edit-question', question: 'third' });
    accept(cp, { type: 'begin-turn' });
    accept(cp, { type: 'finish-turn', ordinal: 3, result: { kind: 'fallback', outcome: 'answer_unverified' } });
    accept(cp, { type: 'edit-question', question: 'fourth' });
    accept(cp, { type: 'begin-turn' });
    const last = accept(cp, question);
    const writes = f.storage.setItem.mock.calls.length;
    expect(read(ready(f.open('restore')))).toEqual({
      ...last, turns: [
        { ordinal: 1, question: question.question, result: { kind: 'answered', answer: '答复\n😊' } },
        { ordinal: 2, question: 'second', result: { kind: 'failed' } },
        { ordinal: 3, question: 'third', result: { kind: 'fallback', outcome: 'answer_unverified' } },
        { ordinal: 4, question: 'fourth', result: { kind: 'interrupted' } },
      ],
    });
    expect(f.storage.setItem).toHaveBeenCalledTimes(writes);
    expect(f.storage.removeItem).not.toHaveBeenCalled();
    const [envelope] = f.entries.values();
    expect(envelope).not.toMatch(/synthetic question|答复|fourth|second|answer_unverified|2d2d2d2d/);
    const nonces = f.storage.setItem.mock.calls.map(([, raw]) => JSON.parse(raw).nonce);
    expect(new Set(nonces).size).toBe(writes);
  });

  it('preserves empty/open and exact partial Respond fields independently of the listing', () => {
    const f = fixture(respond);
    const cp = ready(f.open());
    const empty = accept(cp, { type: 'edit-response', draft: { proposal: '', proposedPrice: '', timeline: '', open: true } });
    expect(read(ready(f.open('restore')))).toEqual(empty);
    const partial = accept(cp, response);
    const reload = ready(f.open('restore'));
    expect(read(reload)).toEqual(partial);
    expect(accept(reload, response)).toEqual(partial);
    expect(f.entries.size).toBe(1);
    expect(readRestoreCredential(f.storage, listing)).toEqual({ status: 'missing' });
    expect([...f.entries.values()][0]).not.toContain('España');
  });

  it('fences interrupted and duplicate callbacks and restores recoverable text with an explicit draft revision', () => {
    const f = fixture(listing);
    const cp = ready(f.open());
    accept(cp, question);
    accept(cp, { type: 'begin-turn' });
    const stop = accept(cp, { type: 'interrupt-turn', ordinal: 1 });
    const finish: Action = { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'late result' } };
    expect(cp.accept(finish)).toEqual({ status: 'invalid-transition' });
    const reload = ready(f.open('restore'));
    expect(reload.accept({ type: 'recover-question', ordinal: 1, draftRevision: 0 })).toEqual({ status: 'invalid-transition' });
    expect(accept(reload, { type: 'recover-question', ordinal: 1, draftRevision: stop.draftRevision }))
      .toMatchObject({ draft: { question: question.question }, draftRevision: stop.draftRevision + 1 });
    accept(reload, { type: 'begin-turn' });
    expect(reload.accept(finish)).toEqual({ status: 'invalid-transition' });
    const complete: Action = { ...finish, ordinal: 2 };
    accept(reload, complete);
    expect(reload.accept(complete)).toEqual({ status: 'invalid-transition' });
  });

  it('does not consume valid reads and prevents stale writers sharing the same storage slot', () => {
    const f = fixture(listing);
    const original = ready(f.open());
    const first = accept(original, question);
    const a = ready(f.open('restore'));
    const b = ready(f.open('restore'));
    expect(read(b)).toEqual(first);
    expect(read(a)).toEqual(first);
    const second = accept(original, { type: 'edit-question', question: 'newer' });
    expect(b.read()).toEqual({ status: 'conflict' });
    expect(a.accept({ type: 'begin-turn' })).toEqual({ status: 'conflict' });
    expect(b.discard()).toEqual({ status: 'conflict' });
    expect(read(ready(f.open('restore')))).toEqual(second);
    f.grant.minimumRevision = second.revision + 1;
    expect(f.open('restore')).toEqual({ status: 'conflict' });
    expect(original.read()).toEqual({ status: 'conflict' });
    f.grant.minimumRevision = 0;
    expect(original.accept(question)).toEqual({ status: 'conflict' });
  });

  it('requires a current matching grant and authenticates immutable scope and envelope', () => {
    const f = fixture(listing);
    accept(ready(f.open()), question);
    const [slot, raw] = [...f.entries][0];
    const restore = (scope: FlowScope, suppliedCredential = credential, suppliedKey = key) =>
      openCheckpoint({ ...f.options, scope }, 'restore', suppliedCredential, suppliedKey);
    for (const patch of [
      { visitId: 'different' }, { generation: 'stale' }, { resourceId: 'other' },
      { destination: '/listings/other' }, { flowId: 'another-flow' },
      { kind: respond.kind, resourceId: respond.resourceId, destination: respond.destination },
    ]) {
      const wrong = { ...listing, ...patch } as FlowScope;
      expect(restore(wrong)).toEqual({ status: 'denied' });
      // Even if the caller supplies a matching grant with the same key, AEAD binds the original scope.
      f.authorization.mockReturnValueOnce({ ...f.grant, scope: wrong });
      if (wrong.flowId !== listing.flowId) f.entries.set(`ai-market:continuity:${wrong.flowId}`, raw);
      expect(restore(wrong)).toEqual({ status: 'invalid-checkpoint' });
    }
    expect(restore({ ...listing, destination: '//evil.example' })).toEqual({ status: 'denied' });
    expect(restore({ ...listing, destination: '/listings/synthetic-listing?response_id=none' })).toEqual({ status: 'denied' });
    expect(restore(listing, 'not-a-credential')).toEqual({ status: 'denied' });
    expect(restore(listing, '8a'.repeat(32))).toEqual({ status: 'denied' });
    expect(restore(listing, credential, new Uint8Array(32))).toEqual({ status: 'invalid-checkpoint' });
    f.authorization.mockReturnValueOnce({ status: 'unavailable' });
    expect(f.open('restore')).toEqual({ status: 'unavailable' });
    expect(readRestoreCredential(f.storage, listing)).toEqual({ status: 'found', credential });
    const envelope = JSON.parse(raw);
    for (const replacement of [
      '{', JSON.stringify({ ...envelope, version: 2 }),
      JSON.stringify({ ...envelope, nonce: '0'.repeat(48) }),
      JSON.stringify({ ...envelope, ciphertext: 'AAA=' }),
    ]) {
      f.entries.set(slot, replacement);
      expect(f.open('restore')).toEqual({ status: 'invalid-checkpoint' });
      expect(f.entries.get(slot)).toBe(replacement);
    }
    expect(f.storage.removeItem).not.toHaveBeenCalled();
  });

  it('does not accept failed writes and allows retry of the same terminal event', () => {
    const f = fixture(listing);
    const cp = ready(f.open());
    accept(cp, question);
    const pending = accept(cp, { type: 'begin-turn' });
    const finish: Action = { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'kept on retry' } };
    f.storage.setItem.mockImplementationOnce(() => { throw new DOMException('Full', 'QuotaExceededError'); });
    expect(cp.accept(finish)).toEqual({ status: 'storage-failed' });
    expect(read(cp)).toEqual(pending);
    expect(read(ready(f.open('restore')))).toMatchObject({ turns: [{ result: { kind: 'interrupted' } }] });
    const done = accept(cp, finish);
    expect(read(ready(f.open('restore')))).toEqual(done);
    f.storage.getItem.mockImplementationOnce(() => { throw new Error('Storage off'); });
    expect(f.open('restore')).toEqual({ status: 'storage-failed' });
    expect(f.open()).toEqual({ status: 'exists' });
    expect(f.entries.size).toBe(1);
  });

  it('fits the whole supported anonymous journey and rejects overflow atomically', () => {
    const f = fixture(listing);
    const cp = ready(f.open());
    for (let i = 1; i <= 20; i++) {
      accept(cp, { type: 'edit-question', question: `${i}:${'💬'.repeat(3997)}` });
      accept(cp, { type: 'begin-turn' });
      accept(cp, { type: 'finish-turn', ordinal: i, result: { kind: 'answered', answer: `${i}:${'📚'.repeat(4096)}` } });
    }
    const last = accept(cp, { type: 'edit-question', question: '問'.repeat(4000) });
    expect(read(ready(f.open('restore')))).toEqual(last);
    expect(cp.accept({ type: 'edit-question', question: 'x'.repeat(MAX_CHECKPOINT_BYTES + 1) }))
      .toEqual({ status: 'capacity' });
    expect(read(ready(f.open('restore')))).toEqual(last);
  });

  it('accepts the exact serialized capacity without losing the previous revision on overflow', () => {
    const f = fixture(respond);
    const cp = ready(f.open());
    const draft = { proposal: '', proposedPrice: '0.', timeline: '', open: true };
    const overhead = JSON.stringify({ kind: 'respond', revision: 1, draftRevision: 1, draft }).length;
    draft.proposal = 'x'.repeat(MAX_CHECKPOINT_BYTES - overhead);
    const full = accept(cp, { type: 'edit-response', draft });
    expect(read(ready(f.open('restore')))).toEqual(full);
    expect(cp.accept({ type: 'edit-response', draft: { ...draft, timeline: 'too large' } }))
      .toEqual({ status: 'capacity' });
    expect(read(ready(f.open('restore')))).toEqual(full);
  });

  it('fits a maximum-length Unicode command plus independent edits and fences concurrent checkpoint writers', () => {
    const f = fixture(respond);
    f.grant.accountId = 'synthetic-seller';
    const cp = ready(f.open());
    const original = { proposal: '🧪'.repeat(5000), proposedPrice: '099.00', timeline: '📚'.repeat(100), open: true };
    const payload = {
      client_response_id: '98bd6e47-b87a-4914-8dd1-80c03f898e1a',
      proposal: original.proposal, proposed_price: 99, proposed_timeline: original.timeline,
    };
    accept(cp, { type: 'edit-response', draft: original });
    const dispatch: Action = {
      type: 'dispatch-response',
      submission: { accountId: f.grant.accountId, draft: original, payload, outcome: 'refused' },
    };
    accept(cp, dispatch);
    const replacement = ready(f.open('restore'));
    const edits = { ...original, proposal: '🗂'.repeat(5000), proposedPrice: '99.' };
    const saved = accept(replacement, { type: 'edit-response', draft: edits });
    expect(saved).toMatchObject({ draft: edits, submission: { draft: original, payload, outcome: 'unconfirmed' } });
    expect(cp.accept(dispatch)).toEqual({ status: 'conflict' });
    expect(replacement.accept({ type: 'edit-response', draft: { ...edits, proposal: '🧪'.repeat(MAX_CHECKPOINT_BYTES / 4) } }))
      .toEqual({ status: 'capacity' });
    expect(read(ready(f.open('restore')))).toEqual(saved);
    const confirmation = { key: payload.client_response_id, responseId: '4b8ffbeb-340f-4d15-9b55-3e76f19f8495' };
    const confirmed = accept(replacement, { type: 'resolve-response', outcome: 'confirmed', ...confirmation });
    const remount = ready(f.open('restore'));
    expect(read(remount)).toEqual(confirmed);
    expect(confirmed).toMatchObject({ confirmation, draft: edits });
    expect(remount.accept({
      type: 'dispatch-response',
      submission: {
        ...dispatch.submission, draft: edits,
        payload: { ...payload, proposal: edits.proposal, client_response_id: crypto.randomUUID() },
      },
    })).toEqual({ status: 'invalid-transition' });
    expect(read(remount)).toEqual(confirmed);
  });

  it.each([listing, respond])('honors an earlier server deadline and rejects a rebased admission time ($kind)', scope => {
    const f = fixture(scope);
    const cp = ready(f.open());
    const draft = accept(cp, scope.kind === 'listing' ? question : response).draft;
    f.grant.expiresAt = startedAt + 100;
    f.setTime(startedAt + 99);
    expect(f.open('restore').status).toBe('ready');
    f.grant.startedAt++;
    expect(f.open('restore')).toEqual({ status: 'invalid-checkpoint' });
    f.grant.startedAt--;
    f.setTime(startedAt + 100);
    expect(f.open('restore')).toEqual({ status: 'expired' });
    expect(cp.read()).toEqual({ status: 'expired', unsentDraft: draft, cleanupPending: false });
  });

  it.each([listing, respond])('uses the original deadline, preserves only the live unsent draft and stays disarmed ($kind)', scope => {
    const f = fixture(scope);
    const cp = ready(f.open());
    if (scope.kind === 'listing') {
      accept(cp, question);
      accept(cp, { type: 'begin-turn' });
      accept(cp, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'private history' } });
    }
    f.setTime(startedAt + hour - 1);
    const last = accept(cp, scope.kind === 'listing' ? question : response);
    // Even an erroneously extended server expiry cannot move the absolute cap.
    f.grant.expiresAt += hour;
    expect(read(ready(f.open('restore')))).toEqual(last);
    f.setTime(startedAt + hour);
    expect(f.open('restore')).toEqual({ status: 'expired' });
    f.setTime(startedAt + hour + 1);
    expect(f.open('restore')).toEqual({ status: 'expired' });
    expect(cp.read()).toEqual({ status: 'expired', unsentDraft: last.draft, cleanupPending: false });
    expect(cp.accept(scope.kind === 'listing' ? question : response)).toEqual({ status: 'expired' });
    expect(f.entries.size).toBe(0);
    f.authorization.mockReturnValue({ status: 'revoked' });
    expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
  });

  it.each([listing, respond])('clears observed revocation earlier than the deadline ($kind)', scope => {
    const f = fixture(scope);
    const cp = ready(f.open());
    accept(cp, scope.kind === 'listing' ? question : response);
    f.authorization.mockReturnValueOnce({ status: 'unavailable' });
    expect(cp.read()).toEqual({ status: 'unavailable' });
    expect(f.entries.size).toBe(1);
    f.authorization.mockReturnValue({ status: 'revoked' });
    expect(f.open('restore')).toEqual({ status: 'revoked' });
    expect(clearRetiredCheckpoint(f.options, credential)).toEqual({ status: 'cleared' });
    expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
    f.authorization.mockReturnValue(f.grant);
    expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
    expect(f.open('restore')).toEqual({ status: 'missing' });
  });

  describe.each([listing, respond])('$kind handoff and cutoff', scope => {
    const edit = scope.kind === 'listing' ? question : response;
    const laterEdit: Action = scope.kind === 'listing'
      ? { type: 'edit-question', question: 'Edited after sign-in' }
      : { type: 'edit-response', draft: { ...response.draft, timeline: 'Edited after sign-in' } };
    const delayedCallback: Action = scope.kind === 'listing'
      ? { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'Delayed result' } }
      : edit;

    it.each(['old handle first', 'restore first'])('keeps accepted state through handoff and lost acknowledgement (%s)', order => {
      const f = fixture(scope);
      const anonymous = ready(f.open());
      if (scope.kind === 'listing') {
        accept(anonymous, question);
        accept(anonymous, { type: 'begin-turn' });
      }
      const latest = accept(anonymous, edit);
      const sealed = [...f.entries];
      // The completion acknowledgement is lost. Until revalidation, neither
      // document has a current decision. Any delayed callback remains fenced.
      f.authorization.mockReturnValue({ status: 'unavailable' });
      expect(anonymous.accept(delayedCallback)).toEqual({ status: 'unavailable' });
      expect(f.open('restore')).toEqual({ status: 'unavailable' });
      Object.assign(f.grant, { accountId: 'account-a', sessionGeneration: 'bound', minimumRevision: latest.revision });
      f.authorization.mockReturnValue(f.grant);
      if (order === 'old handle first') expect(anonymous.read()).toEqual({ status: 'conflict' });
      const bound = ready(f.open('restore'));
      expect(read(bound)).toEqual(latest.kind === 'listing'
        ? { ...latest, turns: latest.turns.map(turn => ({ ...turn, result: { kind: 'interrupted' } })) }
        : latest);
      expect(anonymous.accept(delayedCallback)).toEqual({ status: 'conflict' });
      expect(anonymous.discard()).toEqual({ status: 'conflict' });
      expect([...f.entries]).toEqual(sealed);
      const edited = accept(bound, laterEdit);
      expect(anonymous.read()).toEqual({ status: 'conflict' });

      f.grant.sessionGeneration = 'rotated';
      expect(bound.read()).toEqual({ status: 'conflict' });
      const rotated = ready(f.open('restore'));
      expect(read(rotated)).toEqual(edited);

      f.authorization.mockReturnValue({ status: 'revoked' });
      // An authoritative decision still clears the newest revision of the
      // same credential, even when a superseded handle observes it first.
      expect(anonymous.read()).toEqual({ status: 'revoked', cleanupPending: false });
      expect(rotated.read()).toEqual({ status: 'revoked', cleanupPending: false });
      f.authorization.mockReturnValue(f.grant);
      expect(f.open('restore')).toEqual({ status: 'missing' });
    });

    it.each(['current', 'stale', 'retrieval fails'] as const)('rechecks the cutoff after retrieving a %s copy', scenario => {
      const f = fixture(scope);
      const original = ready(f.open());
      if (scope.kind === 'listing') {
        accept(original, question);
        accept(original, { type: 'begin-turn' });
        accept(original, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'Private history' } });
      }
      const draft = accept(original, edit).draft;
      const current = scenario === 'stale' ? ready(f.open('restore')) : original;
      const latest = scenario === 'stale' ? accept(current, laterEdit).draft : draft;
      f.setTime(startedAt + hour - 1);
      f.storage.getItem.mockImplementationOnce(slot => {
        f.setTime(startedAt + hour);
        if (scenario === 'retrieval fails') throw new Error('Storage off');
        return f.entries.get(slot) ?? null;
      });
      expect(original.read()).toEqual(scenario === 'stale'
        ? { status: 'expired', cleanupPending: false }
        : { status: 'expired', unsentDraft: draft, cleanupPending: false });
      expect(f.open('restore')).toEqual({ status: 'expired' });
      expect(current.read()).toEqual({ status: 'expired', unsentDraft: latest, cleanupPending: false });
      expect(f.entries.size).toBe(0);
    });

    describe('expiry ownership lookup', () => {
      function atCutoff(witnessed = false) {
        const f = fixture(scope);
        f.grant.accountId = 'account-a';
        let token = Symbol();
        const invalidate = () => { token = Symbol(); };
        if (witnessed) {
          f.storage.setItem.mockImplementation((slot, raw) => { f.entries.set(slot, raw); invalidate(); });
          f.storage.removeItem.mockImplementation(slot => { if (f.entries.delete(slot)) invalidate(); });
        }
        const cp = ready(witnessed
          ? openCheckpoint({ ...f.options, expiryInvalidationToken: () => token }, 'start', credential, key)
          : f.open());
        if (scope.kind === 'listing') {
          accept(cp, question);
          accept(cp, { type: 'begin-turn' });
          accept(cp, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'Private history' } });
        }
        const draft = accept(cp, laterEdit).draft;
        const [slot, raw] = [...f.entries][0];
        f.setTime(startedAt + hour);
        return { ...f, cp, draft, slot, raw, invalidate };
      }

      function sealSuccessor(slot: string) {
        const f = fixture(scope);
        f.grant.accountId = 'account-a';
        accept(ready(f.open()), edit);
        const raw = f.entries.get(slot);
        if (raw === undefined) throw new Error('Missing sealed successor');
        return raw;
      }

      const expired = { status: 'expired', cleanupPending: false };

      it.each(['cached copy', 'empty slot'])('keeps the draft after nested expiry returns the %s', observation => {
        const f = atCutoff(observation === 'empty slot');
        const recovered = { ...expired, unsentDraft: f.draft };
        f.storage.getItem.mockImplementationOnce(slot => {
          expect(f.cp.read()).toEqual(recovered);
          return observation === 'cached copy' ? f.raw : f.entries.get(slot) ?? null;
        });
        expect(f.cp.read()).toEqual(recovered);
        expect(f.cp.read()).toEqual(recovered);
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
        expect(f.open('restore')).toEqual({ status: 'expired' });
      });

      it('bounds recursive ownership reads and keeps the draft', () => {
        const f = atCutoff();
        let lookups = 0;
        f.storage.getItem.mockImplementation(slot => {
          if (++lookups > 12) throw new Error('Unbounded lookup');
          f.cp.read();
          return f.entries.get(slot) ?? null;
        });
        expect(f.cp.read()).toEqual({ ...expired, unsentDraft: f.draft });
        expect(lookups).toBeLessThanOrEqual(12);
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it('bounds recursive reads from the authorization callback', () => {
        const f = atCutoff();
        let checks = 0;
        f.authorization.mockImplementation(() => {
          if (++checks > 6) throw new Error('Unbounded authorization');
          expect(f.cp.read()).toEqual({ status: 'unavailable' });
          return f.grant;
        });
        expect(f.cp.read()).toEqual({ ...expired, unsentDraft: f.draft });
        expect(checks).toBeLessThanOrEqual(6);
      });

      it('honors a nested release before using the retrieved copy', () => {
        const f = atCutoff();
        f.storage.getItem.mockImplementationOnce(() => {
          f.cp.release();
          expect(f.cp.read()).toEqual({ status: 'unavailable' });
          return f.raw;
        });
        expect(f.cp.read()).toEqual({ status: 'unavailable' });
        expect(f.cp.discard()).toEqual({ status: 'unavailable' });
        expect(f.entries.get(f.slot)).toBe(f.raw);
        expect(f.storage.removeItem).not.toHaveBeenCalled();
      });

      it.each(['confirmation', 'verification'] as const)(
        'ends recovery when the %s lookup releases the handle', boundary => {
          const f = atCutoff();
          f.authorization.mockClear();
          f.storage.getItem.mockImplementationOnce(() => f.raw);
          if (boundary === 'verification') f.storage.getItem.mockImplementationOnce(() => f.raw);
          f.storage.getItem.mockImplementationOnce(() => {
            f.cp.release();
            expect(f.cp.read()).toEqual({ status: 'unavailable' });
            return f.raw;
          });
          expect(f.cp.read()).toEqual({ status: 'unavailable' });
          expect(f.authorization).toHaveBeenCalledTimes(boundary === 'confirmation' ? 1 : 2);
          expect(f.entries.get(f.slot)).toBe(f.raw);
          expect(f.storage.removeItem).not.toHaveBeenCalled();
        },
      );

      it.each(['unavailable', 'expired'] as const)('honors a nested %s decision', status => {
        const f = atCutoff();
        f.storage.getItem.mockImplementationOnce(() => {
          f.authorization.mockReturnValue({ status });
          expect(f.cp.read()).toEqual(expired);
          return f.raw;
        });
        expect(f.cp.read()).toEqual(expired);
        f.authorization.mockReturnValue(f.grant);
        expect(f.cp.read()).toEqual({ ...expired, unsentDraft: f.draft });
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it('waits to remove the exact copy when authorization is withdrawn during lookup', () => {
        const f = atCutoff();
        f.storage.getItem.mockImplementationOnce(() => {
          f.authorization.mockReturnValue({ status: 'unavailable' });
          return f.raw;
        });
        expect(f.cp.read()).toEqual({ ...expired, cleanupPending: true });
        expect(f.entries.get(f.slot)).toBe(f.raw);
        expect(f.storage.removeItem).not.toHaveBeenCalled();
        f.authorization.mockReturnValue(f.grant);
        expect(f.cp.read()).toEqual({ ...expired, unsentDraft: f.draft });
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it('defers cleanup when the second lookup withdraws authorization', () => {
        const f = atCutoff();
        f.storage.getItem.mockImplementationOnce(() => f.raw).mockImplementationOnce(() => {
          f.authorization.mockReturnValue({ status: 'unavailable' });
          return f.raw;
        });
        expect(f.cp.read()).toEqual({ ...expired, cleanupPending: true });
        expect(f.entries.get(f.slot)).toBe(f.raw);
        expect(f.storage.removeItem).not.toHaveBeenCalled();
        f.authorization.mockReturnValue(f.grant);
        expect(f.cp.read()).toEqual({ ...expired, unsentDraft: f.draft });
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it('defers cleanup when the ownership verification withdraws authorization', () => {
        const f = atCutoff(true);
        f.storage.getItem.mockImplementationOnce(() => f.raw).mockImplementationOnce(() => f.raw);
        f.storage.getItem.mockImplementationOnce(slot => {
          f.authorization.mockReturnValue({ status: 'unavailable' });
          f.invalidate();
          return f.entries.get(slot) ?? null;
        });
        expect(f.cp.read()).toEqual({ ...expired, cleanupPending: true });
        expect(f.entries.get(f.slot)).toBe(f.raw);
        expect(f.storage.removeItem).not.toHaveBeenCalled();
        f.authorization.mockReturnValue(f.grant);
        f.invalidate();
        expect(f.cp.read()).toEqual({ ...expired, unsentDraft: f.draft });
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it.each(['discard', 'revocation'])('keeps nested %s terminal across expiry', operation => {
        const f = atCutoff();
        const revoked = { status: 'revoked', cleanupPending: false };
        f.storage.getItem.mockImplementationOnce(() => {
          if (operation === 'discard') {
            expect(f.cp.discard()).toEqual(revoked);
          } else {
            f.authorization.mockReturnValue({ status: 'revoked' });
            expect(f.cp.read()).toEqual(revoked);
          }
          return f.raw;
        });
        expect(f.cp.read()).toEqual(revoked);
        f.authorization.mockReturnValue(f.grant);
        expect(f.cp.read()).toEqual(revoked);
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it('keeps failed nested revocation pinned when the same credential gets a successor', () => {
        const f = atCutoff();
        const revoked = { status: 'revoked', cleanupPending: false };
        const successor = sealSuccessor(f.slot);
        f.storage.removeItem.mockImplementationOnce(() => { throw new Error('Removal failed'); });
        f.storage.getItem.mockImplementationOnce(() => {
          f.authorization.mockReturnValue({ status: 'revoked' });
          expect(f.cp.read()).toEqual({ ...revoked, cleanupPending: true });
          f.entries.set(f.slot, successor);
          return f.raw;
        });
        expect(f.cp.read()).toEqual(revoked);
        f.authorization.mockReturnValue(f.grant);
        expect(f.cp.read()).toEqual(revoked);
        expect(f.entries.get(f.slot)).toBe(successor);
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it.each(['after lookup', 'after removal'] as const)(
        'withholds the draft and preserves a successor installed by authorization %s', boundary => {
          const f = atCutoff();
          const successor = sealSuccessor(f.slot);
          f.authorization.mockReturnValueOnce(f.grant);
          if (boundary === 'after removal') f.authorization.mockReturnValueOnce(f.grant);
          f.authorization.mockImplementationOnce(() => {
            f.entries.set(f.slot, successor);
            return f.grant;
          });
          expect(f.cp.read()).toEqual(expired);
          expect(f.cp.read()).toEqual(expired);
          expect(f.entries.get(f.slot)).toBe(successor);
          expect(f.storage.removeItem).toHaveBeenCalledTimes(boundary === 'after lookup' ? 0 : 1);
        },
      );

      describe.each(['immediately after removal', 'during later recovery'] as const)('final disclosure %s', phase => {
        function atDisclosure() {
          const f = atCutoff(true);
          const recovered = { ...expired, unsentDraft: f.draft };
          const afterRemoval = phase === 'immediately after removal';
          if (!afterRemoval) expect(f.cp.read()).toEqual(recovered);

          function onFinalLookup(lookup: (slot: string) => string | null) {
            for (let i = 0; i < (afterRemoval ? 3 : 2); i++) {
              f.storage.getItem.mockImplementationOnce(slot => f.entries.get(slot) ?? null);
            }
            f.storage.getItem.mockImplementationOnce(lookup);
          }

          function onFinalAuthorization(authorize: () => typeof f.grant) {
            f.authorization.mockReturnValueOnce(f.grant);
            if (afterRemoval) f.authorization.mockReturnValueOnce(f.grant);
            f.authorization.mockImplementationOnce(authorize);
          }

          return { ...f, recovered, onFinalLookup, onFinalAuthorization };
        }

        it('withholds the draft when the final lookup returns the empty slot after withdrawing authorization', () => {
          const f = atDisclosure();
          const nested: ReturnType<typeof f.cp.read>[] = [];
          const slots: (string | null)[] = [];
          f.onFinalLookup(slot => {
            f.authorization.mockReturnValue({ status: 'unavailable' });
            f.invalidate();
            nested.push(f.cp.read());
            const raw = f.entries.get(slot) ?? null;
            slots.push(raw);
            return raw;
          });
          expect(f.cp.read()).toEqual(expired);
          expect(nested).toEqual([expired]);
          expect(slots).toEqual([null]);
          expect(f.cp.read()).toEqual(expired);
          f.authorization.mockReturnValue(f.grant);
          f.invalidate();
          expect(f.cp.read()).toEqual(f.recovered);
          expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
        });

        it.each(['current', 'cached empty'])('preserves a successor installed by final authorization with a %s lookup', lookup => {
          const f = atDisclosure();
          const successor = sealSuccessor(f.slot);
          f.onFinalAuthorization(() => {
            f.entries.set(f.slot, successor);
            f.invalidate();
            return f.grant;
          });
          if (lookup === 'cached empty') f.onFinalLookup(() => null);
          expect(f.cp.read()).toEqual(expired);
          expect(f.cp.read()).toEqual(expired);
          expect(f.entries.get(f.slot)).toBe(successor);
          expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
          f.storage.removeItem(f.slot);
          expect(f.cp.read()).toEqual(expired);
        });

        it.each(['authorization', 'lookup'])('makes release terminal during final %s', boundary => {
          const f = atDisclosure();
          const nested: ReturnType<typeof f.cp.read>[] = [];
          const release = () => {
            f.cp.release();
            nested.push(f.cp.read());
          };
          if (boundary === 'authorization') {
            f.onFinalAuthorization(() => { release(); return f.grant; });
          } else {
            f.onFinalLookup(slot => { release(); return f.entries.get(slot) ?? null; });
          }
          const released = { status: 'unavailable' };
          expect(f.cp.read()).toEqual(released);
          expect(nested).toEqual([released]);
          expect(f.cp.discard()).toEqual(released);
          expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
        });
      });

      it('keeps verified ownership when removal lands but its acknowledgement fails', () => {
        const f = atCutoff();
        const recovered = { ...expired, unsentDraft: f.draft };
        f.storage.removeItem.mockImplementationOnce(slot => {
          f.entries.delete(slot);
          throw new Error('Removal acknowledgement lost');
        });
        expect(f.cp.read()).toEqual({ ...recovered, cleanupPending: true });
        expect(f.cp.read()).toEqual(recovered);
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      });

      it.each(['replaces the copy', 'rotates the binding', 'retires then replaces the copy'] as const)(
        'withholds the draft and preserves the successor when lookup %s', transition => {
          const f = atCutoff();
          const successor = transition === 'rotates the binding' ? f.raw : `${f.raw}\n`;
          f.storage.getItem.mockImplementationOnce(() => {
            if (transition === 'retires then replaces the copy') {
              expect(f.cp.read()).toEqual({ ...expired, unsentDraft: f.draft });
            }
            if (transition === 'rotates the binding') f.grant.sessionGeneration = 'successor';
            f.entries.set(f.slot, successor);
            return f.raw;
          });
          expect(f.cp.read()).toEqual(expired);
          f.grant.sessionGeneration = 'session';
          expect(f.cp.read()).toEqual(expired);
          expect(f.entries.get(f.slot)).toBe(successor);
          expect(f.storage.removeItem).toHaveBeenCalledTimes(transition === 'retires then replaces the copy' ? 1 : 0);
        },
      );
    });

    describe.each(['retrieval', 'cloning'] as const)('authority changes during %s', phase => {
      it.each([
        ['revocation with failed cleanup', 'revoked'],
        ['account switch', 'revoked'],
        ['generation change', 'conflict'],
        ['higher revision floor', 'conflict'],
        ['displacement', 'conflict'],
        ['unavailable authorization', 'unavailable'],
        ['unavailable clock', 'unavailable'],
        ['bare expiry', 'expired'],
        ['shortened cutoff', 'expired'],
      ] as const)('withholds the snapshot after %s', (transition, status) => {
        const f = fixture(scope);
        f.grant.accountId = 'account-a';
        let time: number | undefined = startedAt;
        const cp = ready(openCheckpoint({ ...f.options, authorizationTime: () => time }, 'start', credential, key));
        if (scope.kind === 'listing') {
          accept(cp, question);
          accept(cp, { type: 'begin-turn' });
          accept(cp, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'Private history' } });
        }
        const latest = accept(cp, edit);
        const [slot, raw] = [...f.entries][0];
        // Change only the serialized bytes, preserving the credential and envelope fields.
        const replacement = `${raw}\n`;
        const change = () => {
          switch (transition) {
            case 'revocation with failed cleanup':
              f.authorization.mockReturnValue({ status: 'revoked' });
              f.storage.removeItem.mockImplementationOnce(() => { throw new Error('Storage off'); });
              break;
            case 'account switch': f.grant.accountId = 'account-b'; break;
            case 'generation change': f.grant.sessionGeneration = 'rotated'; break;
            case 'higher revision floor': f.grant.minimumRevision = latest.revision + 1; break;
            case 'displacement': f.entries.set(slot, replacement); break;
            case 'unavailable authorization': f.authorization.mockReturnValue({ status: 'unavailable' }); break;
            case 'unavailable clock': time = undefined; break;
            case 'bare expiry': f.authorization.mockReturnValue({ status: 'expired' }); break;
            case 'shortened cutoff':
              time = startedAt + 1;
              f.grant.expiresAt = time;
              break;
          }
        };
        const clone = globalThis.structuredClone;
        const copy = vi.spyOn(globalThis, 'structuredClone');
        if (phase === 'retrieval') {
          f.storage.getItem.mockImplementationOnce(() => {
            change();
            return raw;
          });
        } else {
          copy.mockImplementationOnce(value => {
            const published = clone(value);
            change();
            return published;
          });
        }
        const result = cp.read();
        copy.mockRestore();

        if (transition === 'revocation with failed cleanup') {
          expect(result).toEqual({ status, cleanupPending: true });
          expect(f.entries.get(slot)).toBe(raw);
          f.entries.set(slot, replacement);
          expect(cp.read()).toEqual({ status, cleanupPending: false });
          expect(f.entries.get(slot)).toBe(replacement);
          expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
        } else if (status === 'expired' || status === 'revoked') {
          expect(result).toEqual(transition === 'shortened cutoff'
            ? { status, cleanupPending: false, unsentDraft: latest.draft }
            : { status, cleanupPending: false });
          expect(f.entries.has(slot)).toBe(false);
        } else {
          expect(result).toEqual({ status });
          expect(f.entries.get(slot)).toBe(transition === 'displacement' ? replacement : raw);
          expect(f.storage.removeItem).not.toHaveBeenCalled();
          if (status === 'unavailable') {
            time = startedAt;
            f.authorization.mockReturnValue(f.grant);
            expect(read(cp)).toEqual(latest);
          }
        }
      });
    });

    describe.each([
      { crossing: 'setItem', removal: 'succeeds' },
      { crossing: 'setItem', removal: 'fails' },
      { crossing: 'snapshot cloning', removal: 'succeeds' },
      { crossing: 'snapshot cloning', removal: 'fails' },
    ])('cutoff during $crossing when removal $removal', ({ crossing, removal }) => {
      it('expires instead of publishing acceptance when setItem or snapshot cloning crosses the deadline', () => {
        const f = fixture(scope);
        const cp = ready(f.open());
        accept(cp, edit);
        if (scope.kind === 'listing') {
          accept(cp, { type: 'begin-turn' });
          accept(cp, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'Private history' } });
        }
        const draft = laterEdit.type === 'edit-question' ? { question: laterEdit.question } : laterEdit.draft;
        f.setTime(startedAt + hour - 1);
        if (removal === 'fails') {
          f.storage.removeItem.mockImplementation(() => { throw new Error('Storage off'); });
        }
        if (crossing === 'setItem') {
          f.storage.setItem.mockImplementationOnce((slot, raw) => {
            f.entries.set(slot, raw);
            f.setTime(startedAt + hour);
          });
        }
        const clone = globalThis.structuredClone;
        const cloneSpy = crossing === 'snapshot cloning'
          ? vi.spyOn(globalThis, 'structuredClone').mockImplementationOnce(value => {
            const published = clone(value);
            f.setTime(startedAt + hour);
            return published;
          })
          : undefined;
        const result = cp.accept(laterEdit);
        cloneSpy?.mockRestore();
        expect(result).toEqual({ status: 'expired' });
        expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
        expect(f.open('restore')).toEqual({ status: 'expired' });

        if (removal === 'fails') {
          expect(f.entries.size).toBe(1);
          expect(cp.read()).toEqual({ status: 'expired', unsentDraft: draft, cleanupPending: true });
          f.authorization.mockReturnValueOnce({ status: 'unavailable' });
          expect(cp.read()).toEqual({ status: 'expired', cleanupPending: true });
          expect(f.entries.size).toBe(1);
          f.storage.removeItem.mockImplementation(slot => { f.entries.delete(slot); });
        }
        expect(cp.read()).toEqual({ status: 'expired', unsentDraft: draft, cleanupPending: false });
        expect(f.entries.size).toBe(0);
        expect(f.open('restore')).toEqual({ status: 'expired' });
      });
    });

    describe.each(['active', 'unavailable', 'expired'] as const)('deadline authority %s', authority => {
      it.each(['stale first', 'current first'])('only retains the current draft (%s)', order => {
        const f = fixture(scope);
        const stale = ready(f.open());
        accept(stale, edit);
        const current = ready(f.open('restore'));
        const latest = accept(current, laterEdit);
        f.setTime(startedAt + hour);
        if (authority !== 'active') f.authorization.mockReturnValue({ status: authority });
        const staleResult = { status: 'expired', cleanupPending: false };
        const currentResult = authority === 'active' ? { ...staleResult, unsentDraft: latest.draft } : staleResult;
        if (order === 'stale first') {
          expect(stale.read()).toEqual(staleResult);
          expect(f.entries.size).toBe(1);
        }
        expect(current.read()).toEqual(currentResult);
        expect(stale.read()).toEqual(staleResult);
        expect(f.entries.size).toBe(0);
        f.authorization.mockReturnValue(f.grant);
        expect(current.read()).toEqual({ ...staleResult, unsentDraft: latest.draft });
        expect(stale.read()).toEqual(staleResult);
        expect(f.open('restore')).toEqual({ status: 'expired' });
      });
    });

    describe.each(['sign-in', 'same-account rotation'] as const)('%s at the deadline', transition => {
      it.each(['stale first', 'current first'])('requires the current binding even for the same sealed bytes (%s)', order => {
        const f = fixture(scope);
        if (transition === 'same-account rotation') f.grant.accountId = 'account-a';
        const stale = ready(f.open());
        const latest = accept(stale, edit);
        Object.assign(f.grant, { accountId: 'account-a', sessionGeneration: 'next', minimumRevision: latest.revision });
        const current = ready(f.open('restore'));
        f.setTime(startedAt + hour);
        const expired = { status: 'expired', cleanupPending: false };
        if (order === 'stale first') {
          expect(stale.read()).toEqual(expired);
          expect(f.entries.size).toBe(1);
        }
        expect(current.read()).toEqual({ ...expired, unsentDraft: latest.draft });
        expect(stale.read()).toEqual(expired);
        expect(f.entries.size).toBe(0);
        expect(f.open('restore')).toEqual({ status: 'expired' });
      });
    });

    it.each(['read first', 'discard first'])('keeps failed expiry cleanup through discard (%s)', order => {
      const f = fixture(scope);
      const cp = ready(f.open());
      const latest = accept(cp, edit);
      f.setTime(startedAt + hour);
      f.storage.removeItem.mockImplementation(() => { throw new Error('Storage off'); });
      if (order === 'read first') {
        expect(cp.read()).toEqual({ status: 'expired', unsentDraft: latest.draft, cleanupPending: true });
      }
      expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: true });
      expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: true });
      expect(f.entries.size).toBe(1);
      expect(f.open('restore')).toEqual({ status: 'expired' });
      f.storage.removeItem.mockImplementation(slot => { f.entries.delete(slot); });
      expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
      expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: false });
      expect(f.entries.size).toBe(0);
    });

    it.each(['replacement credential', 'same-account rotation'])('does not retarget a failed cutoff discard to a %s', replacement => {
      const f = fixture(scope);
      f.grant.accountId = 'account-a';
      const cp = ready(f.open());
      accept(cp, edit);
      const [slot, raw] = [...f.entries][0];
      // The old handle observed a shortened cutoff which remains sticky for that handle.
      f.grant.expiresAt = startedAt + 100;
      f.setTime(startedAt + 100);
      f.storage.removeItem.mockImplementationOnce(() => { throw new Error('Storage off'); });
      expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: true });
      if (replacement === 'replacement credential') {
        f.entries.set(slot, JSON.stringify({ ...JSON.parse(raw), credential: 'bc'.repeat(32) }));
      } else {
        f.grant.sessionGeneration = 'rotated';
      }
      const replacementCopy = f.entries.get(slot);
      f.authorization.mockReturnValueOnce({ status: 'unavailable' });
      expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: true });
      expect(f.entries.get(slot)).toBe(replacementCopy);
      expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: false });
      expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
      expect(f.entries.get(slot)).toBe(replacementCopy);
      expect(f.storage.removeItem).toHaveBeenCalledTimes(1);
      if (replacement === 'same-account rotation') {
        expect(clearRetiredCheckpoint(f.options, credential)).toEqual({ status: 'cleared' });
      }
    });

    it.each(['matching', 'rotated'] as const)('retries discard after an authorization outage under a %s binding', binding => {
      const f = fixture(scope);
      f.grant.accountId = 'account-a';
      const cp = ready(f.open());
      const latest = accept(cp, edit);
      f.authorization.mockReturnValue({ status: 'unavailable' });
      expect(cp.discard()).toEqual({ status: 'unavailable' });
      expect(cp.read()).toEqual({ status: 'unavailable' });
      expect(cp.discard()).toEqual({ status: 'unavailable' });
      expect(f.storage.removeItem).not.toHaveBeenCalled();
      if (binding === 'rotated') f.grant.sessionGeneration = 'rotated';
      f.authorization.mockReturnValue(f.grant);
      if (binding === 'matching') {
        expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: false });
        expect(cp.discard()).toEqual({ status: 'revoked', cleanupPending: false });
        expect(f.entries.size).toBe(0);
      } else {
        expect(cp.discard()).toEqual({ status: 'conflict' });
        expect(cp.discard()).toEqual({ status: 'conflict' });
        expect(f.storage.removeItem).not.toHaveBeenCalled();
        expect(read(ready(f.open('restore')))).toEqual(latest);
      }
    });

    it('releases live state and leaves retirement of the sealed copy to boot cleanup', () => {
      const f = fixture(scope);
      const cp = ready(f.open());
      accept(cp, edit);
      cp.release();
      f.setTime(startedAt + hour);
      f.authorization.mockReturnValue({ status: 'revoked' });
      expect(cp.read()).toEqual({ status: 'unavailable' });
      expect(cp.accept(laterEdit)).toEqual({ status: 'unavailable' });
      expect(cp.discard()).toEqual({ status: 'unavailable' });
      expect(f.entries.size).toBe(1);
      expect(clearRetiredCheckpoint(f.options, credential)).toEqual({ status: 'cleared' });
      expect(f.entries.size).toBe(0);
    });

    it.each(['unavailable', 'throws'] as const)('retires at the cutoff while authorization %s', outage => {
      const f = fixture(scope);
      f.grant.accountId = 'account-a';
      const cp = ready(f.open());
      if (scope.kind === 'listing') {
        accept(cp, { type: 'edit-question', question: 'Private sent question' });
        accept(cp, { type: 'begin-turn' });
      }
      const latest = accept(cp, edit);
      const block = () => f.authorization.mockImplementation(() => {
        if (outage === 'throws') throw new Error('Revalidation failed');
        return { status: 'unavailable' };
      });
      block();
      f.setTime(startedAt + hour - 1);
      expect(cp.read()).toEqual({ status: 'unavailable' });
      expect(cp.accept(laterEdit)).toEqual({ status: 'unavailable' });
      expect(f.entries.size).toBe(1);
      for (const offset of [0, 1]) {
        f.setTime(startedAt + hour + offset);
        expect(cp.read()).toEqual({ status: 'expired', cleanupPending: false });
        expect(cp.accept(laterEdit)).toEqual({ status: 'expired' });
        expect(f.entries.size).toBe(0);
      }
      f.authorization.mockReturnValue(f.grant);
      expect(cp.read()).toEqual({ status: 'expired', unsentDraft: latest.draft, cleanupPending: false });
      expect(f.open('restore')).toEqual({ status: 'expired' });
      block();
      expect(cp.read()).toEqual({ status: 'expired', cleanupPending: false });
      f.authorization.mockReturnValue({ status: 'revoked' });
      expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
      f.authorization.mockReturnValue(f.grant);
      expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
    });

    it.each([-1, 0, 1])('withholds the draft permanently after account switch at cutoff offset %i', offset => {
      const f = fixture(scope);
      f.grant.accountId = 'account-a';
      const cp = ready(f.open());
      accept(cp, edit);
      f.setTime(startedAt + hour + offset);
      f.authorization.mockReturnValue({ status: 'unavailable' });
      expect(cp.read()).not.toHaveProperty('unsentDraft');
      f.authorization.mockReturnValue({ ...f.grant, accountId: 'account-b' });
      expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
      f.authorization.mockReturnValue(f.grant);
      expect(cp.read()).toEqual({ status: 'revoked', cleanupPending: false });
      expect(f.entries.size).toBe(0);
    });

    it('can clean up a sealed slot at the absolute deadline with a matching extended grant', () => {
      const f = fixture(scope);
      accept(ready(f.open()), edit);
      f.grant.expiresAt += hour;
      f.setTime(startedAt + hour - 1);
      expect(clearRetiredCheckpoint(f.options, credential)).toEqual({ status: 'denied' });
      f.setTime(startedAt + hour);
      expect(clearRetiredCheckpoint(f.options, 'bc'.repeat(32))).toEqual({ status: 'denied' });
      expect(f.open('restore')).toEqual({ status: 'expired' });
      expect(clearRetiredCheckpoint(f.options, credential)).toEqual({ status: 'cleared' });
      expect(f.entries.size).toBe(0);
    });

    it('retries cutoff cleanup and keeps a sibling credential intact', () => {
      const f = fixture(scope);
      const cp = ready(f.open());
      accept(cp, edit);
      f.setTime(startedAt + hour);
      f.authorization.mockImplementationOnce(() => { throw new Error('Revalidation failed'); });
      f.storage.removeItem.mockImplementationOnce(() => { throw new Error('Storage off'); });
      expect(cp.accept(laterEdit)).toEqual({ status: 'expired' });
      expect(f.entries.size).toBe(1);
      const [slot, raw] = [...f.entries][0];
      f.authorization.mockReturnValueOnce({ status: 'unavailable' });
      expect(cp.read()).toEqual({ status: 'expired', cleanupPending: false });
      expect(f.entries.size).toBe(0);
      const replacement = JSON.stringify({ ...JSON.parse(raw), credential: 'bc'.repeat(32) });
      f.entries.set(slot, replacement);
      expect(cp.read()).toEqual({ status: 'expired', cleanupPending: false });
      expect(f.entries.get(slot)).toBe(replacement);
    });
  });

  it('releases the old document and retries failed cleanup after an account switch', () => {
    const f = fixture(respond);
    const anonymous = ready(f.open());
    const latest = accept(anonymous, response);
    anonymous.release();
    f.grant.accountId = 'account-a';
    f.grant.sessionGeneration = 'bound-session';
    f.grant.minimumRevision = latest.revision;
    const bound = ready(f.open('restore'));
    expect(read(bound)).toEqual(latest);
    expect(anonymous.read()).toEqual({ status: 'unavailable' });
    f.grant.accountId = 'account-b';
    f.storage.removeItem.mockImplementationOnce(() => { throw new Error('Storage off'); });
    expect(bound.read()).toEqual({ status: 'revoked', cleanupPending: true });
    f.grant.accountId = 'account-a';
    expect(bound.read()).toEqual({ status: 'revoked', cleanupPending: false });
    expect(f.open('restore')).toEqual({ status: 'missing' });
  });
});
