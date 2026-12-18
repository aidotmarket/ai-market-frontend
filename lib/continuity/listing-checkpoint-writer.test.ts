import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex } from '@noble/ciphers/utils.js';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openCheckpoint, type CheckpointOptions, type FlowScope } from './checkpoint';
import type { ListingCheckpointOwner } from './listing-checkpoint-writer';

const scope: Extract<FlowScope, { kind: 'listing' }> = {
  kind: 'listing', resourceId: 'listing', destination: '/listings/listing',
  flowId: 'flow', visitId: 'visit', generation: 'generation',
};
const credential = '4a'.repeat(32);
const key = new Uint8Array(32).fill(42);
const start = 10_000;
const cutoff = 20_000;
const edit = (question: string) => ({ type: 'edit-question' as const, question });

function fixture(accountId: string | null = null) {
  const grant = {
    status: 'active' as const, scope, credential, accountId, sessionGeneration: 'session',
    startedAt: start, expiresAt: cutoff, minimumRevision: 0,
  };
  const time: { value: number | undefined } = { value: start };
  const entries = new Map<string, string>();
  const storage = {
    getItem: vi.fn((slot: string) => entries.get(slot) ?? null),
    setItem: vi.fn((slot: string, value: string) => { entries.set(slot, value); }),
    removeItem: vi.fn((slot: string) => { entries.delete(slot); }),
  };
  const binding = { document: Symbol(), publication: Symbol(), accountId, lease: {}, deadline: cutoff };
  const lifetime = new AbortController();
  const report = vi.fn<ListingCheckpointOwner['report']>(async () => 'applied');
  const owner: ListingCheckpointOwner = {
    authorize(context, revision) {
      if (context.document === binding.document && context.publication === binding.publication
        && context.accountId === binding.accountId && context.sessionGeneration === 'session') {
        return { publication: binding.publication, lease: binding.lease, revision, deadline: binding.deadline };
      }
    },
    report,
  };
  const options = {
    storage, scope, authorization: () => grant, authorizationTime: () => time.value,
    listingWriter: { owner, document: binding.document, publication: binding.publication, signal: lifetime.signal },
  };
  function open(mode: 'start' | 'restore' = 'start', overrides?: Partial<CheckpointOptions>) {
    const result = openCheckpoint({ ...options, ...overrides }, mode, credential, key);
    if (result.status !== 'ready') throw new Error(result.status);
    return result.checkpoint;
  }
  return { entries, storage, grant, time, binding, lifetime, report, options, open };
}

type Reply = Awaited<ReturnType<ListingCheckpointOwner['report']>>;

function delayed() {
  let reply!: (result: Reply) => void;
  const result = new Promise<Reply>(resolve => { reply = resolve; });
  return { result, reply };
}

async function settle() {
  await new Promise<void>(resolve => setImmediate(resolve));
}

function diskCheckpoint(file: string): CheckpointOptions['storage'] {
  return {
    getItem: () => existsSync(file) ? readFileSync(file, 'utf8') : null,
    setItem: (_slot, raw) => {
      writeFileSync(file + '.new', raw, { flush: true });
      renameSync(file + '.new', file);
    },
    removeItem: () => rmSync(file, { force: true }),
  };
}

describe('sealed listing checkpoint dispatch', () => {
  it('recovers the exact observation from a persisted encrypted replacement with a fresh owner interface', async () => {
    const f = fixture();
    const directory = mkdtempSync(join(tmpdir(), 'listing-seal-'));
    const file = join(directory, 'checkpoint');
    try {
      const original = f.open('start', { storage: diskCheckpoint(file) });
      f.report.mockResolvedValueOnce('unavailable');
      expect(original.accept(edit('persisted private draft')).status).toBe('accepted');
      await settle();
      expect(readFileSync(file, 'utf8')).not.toContain('persisted private draft');
      expect(f.report).toHaveBeenCalledTimes(1);
      original.release();
      const event = f.report.mock.calls[0][2];
      f.binding.lease = {};
      const recoverReport = vi.fn<ListingCheckpointOwner['report']>(async () => 'applied');
      const fresh = f.open('restore', { storage: diskCheckpoint(file), listingWriter: {
        ...f.options.listingWriter,
        owner: { authorize: f.options.listingWriter.owner.authorize, report: recoverReport },
      } });
      await settle();
      expect(recoverReport).toHaveBeenCalledExactlyOnceWith(expect.anything(), f.binding.lease, event, true);
      expect(fresh.read()).toMatchObject({ status: 'active', snapshot: { revision: 1,
        draft: { question: 'persisted private draft' } } });
      fresh.release();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it.each([
    [2, 'undefined'], [2, 'throws'], [3, 'undefined'], [3, 'throws'],
  ] as const)('retires the writer when unchanged acceptance clock read %i %s', async (observation, failure) => {
    const f = fixture('authenticated-account');
    const directory = mkdtempSync(join(tmpdir(), 'listing-seal-'));
    const file = join(directory, 'checkpoint');
    const authorizationTime = vi.fn<NonNullable<CheckpointOptions['authorizationTime']>>(() => start);
    const first = delayed();
    const original = f.open('start', { storage: diskCheckpoint(file), authorizationTime });
    try {
      f.report.mockReturnValueOnce(first.result);
      expect(original.accept(edit('first')).status).toBe('accepted');
      await settle();
      expect(f.report).toHaveBeenCalledTimes(1);
      const head = f.report.mock.calls[0][2];
      expect(original.accept(edit('queued')).status).toBe('accepted');
      const queued = readFileSync(file, 'utf8');

      for (let read = 1; read < observation; read++) authorizationTime.mockReturnValueOnce(start);
      authorizationTime.mockImplementationOnce(() => {
        if (failure === 'throws') throw new Error('clock unavailable');
        return undefined;
      });
      expect(original.accept(edit('queued'))).toEqual({ status: 'unavailable' });
      first.reply('applied');
      await settle();
      expect(f.report).toHaveBeenCalledTimes(1);
      expect(readFileSync(file, 'utf8')).toBe(queued);
      expect(await original.retryListingReport?.()).toBe(false);
      expect(original.accept(edit('retired')).status).toBe('unavailable');
      expect(f.report).toHaveBeenCalledTimes(1);

      original.release();
      f.binding.document = Symbol();
      f.binding.publication = Symbol();
      f.binding.lease = {};
      const fresh = f.open('restore', { storage: diskCheckpoint(file), listingWriter: {
        ...f.options.listingWriter, document: f.binding.document, publication: f.binding.publication,
        signal: new AbortController().signal,
      } });
      try {
        expect(fresh.accept(edit('queued')).status).toBe('unavailable');
        await settle();
        expect(f.report).toHaveBeenCalledTimes(3);
        expect(f.report).toHaveBeenNthCalledWith(2, expect.anything(), f.binding.lease, head, true);
        expect(f.report).toHaveBeenNthCalledWith(3, expect.anything(), f.binding.lease,
          expect.objectContaining({ previousRevision: 1, revision: 2 }), true);
        expect(readFileSync(file, 'utf8')).not.toBe(queued);
        expect(fresh.accept(edit('queued'))).toMatchObject({
          status: 'accepted', snapshot: { revision: 2, draft: { question: 'queued' } },
        });
        expect(fresh.accept(edit('recovered'))).toMatchObject({ status: 'accepted', snapshot: { revision: 3 } });
        await settle();
        expect(f.report.mock.lastCall?.slice(2)).toEqual([expect.objectContaining({ revision: 3 }), false]);
      } finally {
        fresh.release();
      }
    } finally {
      original.release();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('uses the verified revision-zero baseline and serializes durable edits and correlated turns', async () => {
    const f = fixture();
    const first = delayed();
    const checkpoint = f.open();
    const baseline = [...f.entries.values()][0];
    expect(checkpoint.read()).toMatchObject({ status: 'active', snapshot: { revision: 0 } });
    expect(f.report).not.toHaveBeenCalled();
    f.report.mockImplementationOnce(async (_binding, _lease, event) => {
      expect([...f.entries.values()][0]).not.toBe(baseline);
      expect(Object.isFrozen(event)).toBe(true);
      return first.result;
    });
    expect(checkpoint.accept(edit('private draft'))).toMatchObject({ status: 'accepted', snapshot: { revision: 1 } });
    await settle();
    expect(checkpoint.accept(edit('private question')).status).toBe('accepted');
    expect(checkpoint.accept({ type: 'begin-turn', protectUntilTerminal: true }).status).toBe('accepted');
    expect(checkpoint.accept({ type: 'finish-turn', ordinal: 1, privateReply: true,
      result: { kind: 'answered', answer: 'private answer' } }).status).toBe('accepted');
    expect(f.report).toHaveBeenCalledTimes(1);
    first.reply('applied');
    await settle();
    const events = f.report.mock.calls.map(([, , event]) => event);
    expect(events).toEqual([
      { id: expect.any(String), kind: 'edit', previousRevision: 0, revision: 1 },
      { id: expect.any(String), kind: 'edit', previousRevision: 1, revision: 2 },
      { id: expect.any(String), kind: 'pending-turn', previousRevision: 2, revision: 3, ordinal: 1, turnId: expect.any(String) },
      { id: expect.any(String), kind: 'terminal-turn', previousRevision: 3, revision: 4, ordinal: 1, turnId: expect.any(String) },
    ]);
    expect(events[2]).toMatchObject({ turnId: (events[3] as { turnId: string }).turnId });
    expect(new Set(events.map(event => event.id)).size).toBe(4);
    for (const [binding, lease, event] of f.report.mock.calls) {
      expect(binding).toEqual({ document: f.binding.document, publication: f.binding.publication,
        scope, accountId: null, sessionGeneration: 'session' });
      expect(lease).toBe(f.binding.lease);
      expect(JSON.stringify(event)).not.toContain('private');
    }
    expect(JSON.stringify([...f.entries.values()])).not.toContain('private');
    const restored = f.open('restore');
    expect(restored.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed',
      snapshot: { revision: 4, turns: [{ result: { kind: 'answered', answer: 'private answer' } }] } });
  });

  it.each(['ignored', 'throws', 'displaced'] as const)('withholds reports when a replacement is %s', async mode => {
    const f = fixture();
    const checkpoint = f.open();
    f.storage.setItem.mockImplementationOnce((slot) => {
      if (mode === 'throws') throw new Error('write failed');
      if (mode === 'displaced') f.entries.set(slot, 'replacement');
    });
    expect(checkpoint.accept(edit('private draft')).status).toBe('storage-failed');
    await settle();
    expect(f.report).not.toHaveBeenCalled();
  });

  it.each(['applied', 'pending', 'stale', 'denied', 'unavailable'] as const)
  ('fences restored edits while an exact recovery returns %s', async observed => {
    const f = fixture();
    const checkpoint = f.open();
    f.report.mockResolvedValueOnce('unavailable');
    expect(checkpoint.accept(edit('first')).status).toBe('accepted');
    await settle();
    const original = f.report.mock.calls[0][2];
    checkpoint.release();
    f.binding.lease = {};
    const recovery = delayed();
    const submission = delayed();
    f.report.mockReturnValueOnce(recovery.result);
    if (observed === 'pending') f.report.mockReturnValueOnce(submission.result);
    const [[slot, ciphertext]] = f.entries;
    const fresh = f.open('restore');
    const unchanged = () => {
      expect(fresh.accept(edit('blocked edit'))).toEqual({ status: 'unavailable' });
      expect(fresh.accept(edit('first'))).toEqual({ status: 'unavailable' });
      expect(f.entries.get(slot)).toBe(ciphertext);
      expect(fresh.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed',
        snapshot: { revision: 1, draft: { question: 'first' } } });
    };
    unchanged();
    await settle();
    expect(f.report).toHaveBeenNthCalledWith(2, expect.anything(), f.binding.lease, original, true);
    unchanged();
    recovery.reply(observed);
    await settle();
    if (observed === 'stale' || observed === 'denied') {
      unchanged();
      expect(await fresh.retryListingReport?.()).toBe(false);
      expect(f.report).toHaveBeenCalledTimes(2);
      return;
    }
    if (observed === 'pending') {
      expect(f.report.mock.calls[2][2]).toBe(f.report.mock.calls[1][2]);
      expect(f.report.mock.calls[2][3]).toBe(false);
      unchanged();
      submission.reply('applied');
      await settle();
    }
    if (observed === 'unavailable') {
      unchanged();
      expect(await fresh.retryListingReport?.()).toBe(true);
      expect(f.report).toHaveBeenNthCalledWith(3, expect.anything(), f.binding.lease, original, true);
    }
    expect(f.entries.get(slot)).not.toBe(ciphertext);
    expect(fresh.accept(edit('reconciled'))).toMatchObject({ status: 'accepted', snapshot: { revision: 2 } });
    await settle();
    expect(f.report.mock.lastCall?.slice(2)).toEqual([expect.objectContaining({ revision: 2 }), false]);
  });

  it('keeps restored successors fenced through a failed acknowledgement and delayed reconciliation', async () => {
    const f = fixture();
    const original = f.open();
    f.report.mockResolvedValueOnce('unavailable');
    original.accept(edit('first'));
    original.accept(edit('second'));
    await settle();
    original.release();

    const [[slot, ciphertext]] = f.entries;
    const head = delayed();
    f.report.mockReturnValueOnce(head.result);
    const restored = f.open('restore');
    await settle();
    f.storage.setItem.mockImplementationOnce(() => { throw new Error('ack storage failed'); });
    head.reply('applied');
    await settle();
    expect(f.report).toHaveBeenCalledTimes(2);
    expect(restored.accept(edit('blocked after failed acknowledgement')).status).toBe('unavailable');
    expect(f.entries.get(slot)).toBe(ciphertext);

    const successor = delayed();
    f.report.mockResolvedValueOnce('applied').mockReturnValueOnce(successor.result);
    expect(await restored.retryListingReport?.()).toBe(true);
    await settle();
    expect(f.report.mock.calls.map(([, , event, recover]) => [event.revision, recover])).toEqual(
      [[1, false], [1, true], [1, true], [2, true]]);
    expect(f.report.mock.calls[2][2]).toBe(f.report.mock.calls[1][2]);
    const afterFirstAck = f.entries.get(slot);
    expect(afterFirstAck).not.toBe(ciphertext);
    expect(restored.accept(edit('blocked during successor recovery')).status).toBe('unavailable');
    expect(f.entries.get(slot)).toBe(afterFirstAck);
    expect(restored.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed',
      snapshot: { revision: 2, draft: { question: 'second' } } });
    successor.reply('pending');
    await settle();
    expect(f.report.mock.lastCall?.slice(2)).toEqual([f.report.mock.calls[3][2], false]);
    expect(restored.accept(edit('after both acknowledgements')))
      .toMatchObject({ status: 'accepted', snapshot: { revision: 3 } });
    await settle();
  });

  it.each(['clock loss', 'ignored acknowledgement'] as const)
  ('resumes from fresh authority after %s prevents verified acknowledgement', async failure => {
    const f = fixture();
    const original = f.open();
    f.report.mockResolvedValueOnce('unavailable');
    original.accept(edit('first'));
    await settle();
    original.release();

    const [[slot, ciphertext]] = f.entries;
    const response = delayed();
    f.report.mockReturnValueOnce(response.result);
    const restored = f.open('restore');
    await settle();
    if (failure === 'clock loss') f.time.value = undefined;
    else f.storage.setItem.mockImplementationOnce(() => {});
    response.reply('applied');
    await settle();
    f.time.value = start;
    expect(await restored.retryListingReport?.()).toBe(false);
    expect(restored.accept(edit('blocked')).status).toBe(failure === 'clock loss' ? 'unavailable' : 'conflict');
    expect(f.entries.get(slot)).toBe(ciphertext);
    restored.release();

    f.binding.lease = {};
    const fresh = f.open('restore');
    expect(fresh.accept(edit('still recovering')).status).toBe('unavailable');
    await settle();
    expect(f.report).toHaveBeenNthCalledWith(3, expect.anything(), f.binding.lease, f.report.mock.calls[0][2], true);
    expect(fresh.accept(edit('recovered'))).toMatchObject({ status: 'accepted', snapshot: { revision: 2 } });
    await settle();
  });

  it('projects a pending turn locally and reports its interruption only after a new verified seal', async () => {
    const f = fixture();
    const first = f.open();
    first.accept(edit('question'));
    first.accept({ type: 'begin-turn', protectUntilTerminal: true });
    await settle();
    const pending = f.report.mock.calls[1][2];
    first.release();
    const checkpoint = f.open('restore');
    expect(checkpoint.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed',
      snapshot: { revision: 2, turns: [{ result: { kind: 'interrupted' }, privateReply: true }] } });
    expect(f.report).toHaveBeenCalledTimes(2);
    expect(checkpoint.accept(edit('blocked until interruption seals')).status).toBe('invalid-transition');
    f.report.mockResolvedValueOnce('unavailable');
    expect(checkpoint.recoverInterruption?.()).toMatchObject({ status: 'accepted', snapshot: { revision: 3 } });
    await settle();
    expect(f.report.mock.calls[2][2]).toMatchObject({
      kind: 'interrupted-recovery', previousRevision: 2, revision: 3, ordinal: 1,
      turnId: (pending as { turnId: string }).turnId,
    });
    checkpoint.release();
    const restored = f.open('restore');
    await settle();
    expect(f.report).toHaveBeenNthCalledWith(4, expect.anything(), f.binding.lease, f.report.mock.calls[2][2], true);
    restored.release();
  });

  it('keeps projected interruption out of acknowledgement rewrites', async () => {
    const f = fixture();
    const first = f.open();
    first.accept(edit('question'));
    await settle();
    f.report.mockResolvedValueOnce('unavailable');
    first.accept({ type: 'begin-turn' });
    await settle();
    first.release();
    const response = delayed();
    f.report.mockReturnValueOnce(response.result);
    const [[slot, ciphertext]] = f.entries;
    const recovered = f.open('restore');
    expect(recovered.recoverInterruption?.()).toEqual({ status: 'unavailable' });
    await settle();
    expect(recovered.recoverInterruption?.()).toEqual({ status: 'unavailable' });
    expect(recovered.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed', snapshot: {
      revision: 2, turns: [{ result: { kind: 'interrupted' } }],
    } });
    expect(f.entries.get(slot)).toBe(ciphertext);
    response.reply('applied');
    await settle();
    expect(f.report.mock.calls.map(([, , event, recover]) => [event.revision, recover])).toEqual(
      [[1, false], [2, false], [2, true]]);
    recovered.release();
    const restored = f.open('restore');
    expect(restored.read()).toMatchObject({ status: 'active', snapshot: { revision: 2,
      turns: [{ result: { kind: 'interrupted' } }] } });
    expect(restored.recoverInterruption?.().status).toBe('accepted');
    await settle();
    expect(f.report.mock.calls[3][2]).toMatchObject({ kind: 'interrupted-recovery', revision: 3 });
  });

  const firstId = '00000000-0000-0000-0000-000000000001';
  const secondId = '00000000-0000-0000-0000-000000000002';
  const turn = { ordinal: 1, turnId: '00000000-0000-0000-0000-000000000003' };
  const otherTurnId = '00000000-0000-0000-0000-000000000004';
  const pendingEvent = { kind: 'pending-turn', id: firstId, previousRevision: 1, revision: 2, ...turn };
  const nextEvent = { id: secondId, previousRevision: 2, revision: 3 };
  it.each([
    { reason: 'wrong revision', events: [pendingEvent] },
    { reason: 'wrong pending ordinal', events: [], pendingTurn: { ...turn, ordinal: 2 } },
    { reason: 'duplicate event IDs', events: [pendingEvent, { ...nextEvent, kind: 'edit', id: firstId }] },
    { reason: 'mismatched terminal turn ID', terminal: true,
      events: [pendingEvent, { ...nextEvent, kind: 'terminal-turn', ...turn, turnId: otherTurnId }] },
    { reason: 'mismatched interruption turn ID', terminal: true,
      events: [pendingEvent, { ...nextEvent, kind: 'interrupted-recovery', ...turn, turnId: otherTurnId }] },
    { reason: 'mismatched pending turn ID', events: [pendingEvent, { ...nextEvent, kind: 'edit' }],
      pendingTurn: { ...turn, turnId: otherTurnId } },
  ])('rejects encrypted dispatch metadata with $reason before attempting recovery', async ({
    events, terminal, pendingTurn = terminal ? undefined : turn,
  }) => {
    const f = fixture();
    const checkpoint = f.open('start', { listingWriter: undefined });
    checkpoint.accept(edit('draft'));
    checkpoint.accept({ type: 'begin-turn' });
    checkpoint.accept(terminal ? { type: 'interrupt-turn', ordinal: 1 } : edit('next draft'));
    const read = checkpoint.read();
    if (read.status !== 'active') throw new Error(read.status);
    checkpoint.release();
    const [[slot]] = f.entries;
    const nonce = crypto.getRandomValues(new Uint8Array(24));
    const aad = new TextEncoder().encode(JSON.stringify([
      1, scope.visitId, scope.generation, scope.flowId, scope.kind, scope.resourceId, scope.destination, credential, start,
    ]));
    const payload = new TextEncoder().encode(JSON.stringify({
      ...read.snapshot, listingDispatch: { deadline: cutoff, events, pendingTurn },
    }));
    const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(payload);
    const raw = JSON.stringify({ version: 1, credential, nonce: bytesToHex(nonce),
      ciphertext: Buffer.from(ciphertext).toString('base64') });
    f.entries.set(slot, raw);
    expect(openCheckpoint(f.options, 'restore', credential, key)).toEqual({ status: 'invalid-checkpoint' });
    await settle();
    expect(f.report).not.toHaveBeenCalled();
    expect(f.entries.get(slot)).toBe(raw);
  });

  it('withholds the queued successor if recording an acknowledgement fails', async () => {
    const f = fixture();
    const checkpoint = f.open();
    const first = delayed();
    f.report.mockReturnValueOnce(first.result);
    checkpoint.accept(edit('first'));
    checkpoint.accept(edit('second'));
    await settle();
    f.storage.setItem.mockImplementationOnce(() => { throw new Error('ack storage failed'); });
    first.reply('applied');
    await settle();
    expect(f.report).toHaveBeenCalledTimes(1);
    expect(checkpoint.accept(edit('blocked')).status).toBe('unavailable');
    expect(await checkpoint.retryListingReport?.()).toBe(true);
    await settle();
    expect(f.report.mock.calls.map(([, , event, recover]) => [event.revision, recover])).toEqual(
      [[1, false], [1, true], [2, false]]);
  });

  it.each([
    'expired', 'clock unavailable', 'clock throws', 'grant unavailable', 'grant throws',
    'release', 'publication', 'document', 'account', 'lease', 'displacement',
  ] as const)
  ('stops all later owner calls after %s with a report already in flight', async loss => {
    const f = fixture('authenticated-account');
    const authorization = vi.fn<CheckpointOptions['authorization']>(() => f.grant);
    const checkpoint = f.open('start', { authorization });
    const first = delayed();
    f.report.mockReturnValueOnce(first.result);
    checkpoint.accept(edit('first'));
    await settle();
    checkpoint.accept(edit('live local draft'));
    switch (loss) {
      case 'expired': f.time.value = cutoff; break;
      case 'clock unavailable': f.time.value = undefined; break;
      case 'clock throws': Object.defineProperty(f.time, 'value', { get() { throw new Error('uncertain'); } }); break;
      case 'grant unavailable':
        authorization.mockReturnValueOnce({ status: 'unavailable' });
        expect(checkpoint.accept(edit('live local draft'))).toEqual({ status: 'unavailable' });
        break;
      case 'grant throws':
        authorization.mockImplementationOnce(() => { throw new Error('grant unavailable'); });
        expect(checkpoint.accept(edit('live local draft'))).toEqual({ status: 'unavailable' });
        break;
      case 'release': checkpoint.release(); break;
      case 'publication': f.lifetime.abort(); break;
      case 'document': f.binding.document = Symbol(); break;
      case 'account': f.grant.accountId = 'other-account'; break;
      case 'lease': f.binding.lease = {}; break;
      case 'displacement': f.entries.set([...f.entries.keys()][0], 'other sealed copy'); break;
    }
    first.reply('applied');
    await settle();
    if (loss === 'clock unavailable') f.time.value = start;
    expect(await checkpoint.retryListingReport?.()).toBe(false);
    expect(f.report).toHaveBeenCalledTimes(1);
    if (loss === 'expired') {
      expect(checkpoint.read()).toMatchObject({ status: 'expired', unsentDraft: { question: 'live local draft' } });
    }
  });

  it('requires a current clock before first dispatch and before submitting a recovered pending event', async () => {
    const f = fixture('authenticated-account');
    const now = vi.fn(() => start);
    expect(openCheckpoint({ ...f.options, authorizationTime: undefined, now }, 'start', credential, key))
      .toEqual({ status: 'unavailable' });
    expect(now).not.toHaveBeenCalled();
    const initial = f.open();
    initial.accept(edit('private draft'));
    f.time.value = undefined;
    await settle();
    expect(f.report).not.toHaveBeenCalled();
    initial.release();
    f.time.value = start;
    f.report.mockImplementationOnce(async () => { f.time.value = cutoff; return 'pending'; });
    const checkpoint = f.open('restore');
    await settle();
    expect(f.report.mock.calls.map(([, , , recover]) => recover)).toEqual([true]);
    expect(await checkpoint.retryListingReport?.()).toBe(false);
  });

  it('preserves a tightened deadline through an acknowledged replacement and fresh restore', async () => {
    const f = fixture();
    const checkpoint = f.open();
    f.binding.deadline = f.grant.expiresAt = cutoff - 100;
    checkpoint.accept(edit('private draft'));
    await settle();
    checkpoint.release();
    f.grant.expiresAt = cutoff;
    const fresh = f.open('restore');
    expect(fresh.deadline()).toBe(cutoff - 100);
    f.time.value = cutoff - 100;
    expect(fresh.accept(edit('too late')).status).toBe('expired');
    expect(f.report).toHaveBeenCalledTimes(1);
  });

  it('requires the current publication to agree with the checkpoint revision and effective cutoff', async () => {
    const f = fixture();
    const checkpoint = f.open();
    f.binding.deadline = cutoff + 1;
    expect(checkpoint.accept(edit('deadline mismatch')).status).toBe('unavailable');
    f.binding.deadline = cutoff;
    const authorize = vi.spyOn(f.options.listingWriter.owner, 'authorize');
    authorize.mockReturnValueOnce({ lease: f.binding.lease, publication: f.binding.publication, revision: 1, deadline: cutoff });
    expect(checkpoint.accept(edit('revision mismatch')).status).toBe('unavailable');
    authorize.mockReturnValueOnce({ lease: f.binding.lease, publication: Symbol(), revision: 0, deadline: cutoff });
    expect(checkpoint.accept(edit('publication mismatch')).status).toBe('unavailable');
    await settle();
    expect(f.report).not.toHaveBeenCalled();
    expect(f.storage.setItem).toHaveBeenCalledTimes(1);
  });

  it('permits disarmed readback from a clone while withholding edits and recovery reports', async () => {
    const f = fixture();
    const original = f.open();
    f.report.mockResolvedValueOnce('unavailable');
    original.accept(edit('question'));
    await settle();
    const copy = new Map(f.entries);
    const clone = f.open('restore', {
      storage: { getItem: slot => copy.get(slot) ?? null, setItem: (slot, raw) => { copy.set(slot, raw); },
        removeItem: slot => { copy.delete(slot); } },
      listingWriter: { ...f.options.listingWriter, document: Symbol() },
    });
    expect(clone.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed', snapshot: { revision: 1 } });
    expect(clone.accept(edit('clone edit')).status).toBe('unavailable');
    expect(await clone.retryListingReport?.()).toBe(false);
    expect(f.report).toHaveBeenCalledTimes(1);
  });

  it.each(['stale', 'denied', 'unavailable', 'pending'] as const)('blocks successors after a %s reply', async status => {
    const f = fixture();
    const checkpoint = f.open();
    f.report.mockResolvedValue(status);
    checkpoint.accept(edit('first'));
    checkpoint.accept(edit('queued'));
    await settle();
    expect(checkpoint.accept(edit('later')).status).toBe('unavailable');
    expect(await checkpoint.retryListingReport?.()).toBe(false);
    expect(new Set(f.report.mock.calls.map(([, , event]) => event.revision))).toEqual(new Set([1]));
    expect(f.report).toHaveBeenCalledTimes(status === 'stale' || status === 'denied' ? 1 : status === 'pending' ? 3 : 2);
  });
});
