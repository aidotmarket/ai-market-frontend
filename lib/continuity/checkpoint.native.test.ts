// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openCheckpoint, type FlowScope } from './checkpoint';
import { openListingCheckpoint } from './listing';
import { openRespondCheckpoint } from './respond';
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
  let time: number | undefined = startedAt;
  const grant = {
    status: 'active' as const, scope, credential, accountId: null, sessionGeneration: 'session',
    startedAt, expiresAt: startedAt + hour, minimumRevision: 0,
  };
  const authorization = vi.fn<Parameters<typeof openCheckpoint>[0]['authorization']>(() => grant);
  const options = { storage: window.sessionStorage, scope, authorization, authorizationTime: () => time };
  return { grant, authorization, options, setTime: (value: number | undefined) => { time = value; } };
}

function prepareDraft(scope: FlowScope, checkpoint: ReturnType<typeof ready>, edit: Action) {
  if (scope.kind === 'listing') {
    accept(checkpoint, question);
    accept(checkpoint, { type: 'begin-turn' });
    accept(checkpoint, { type: 'finish-turn', ordinal: 1, result: { kind: 'answered', answer: 'Private history' } });
  }
  return accept(checkpoint, edit);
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

describe.each([listing, respond])('native $kind checkpoint ownership', scope => {
  const edit = scope.kind === 'listing' ? question : response;
  const laterEdit: Action = scope.kind === 'listing'
    ? { type: 'edit-question', question: 'Edited after sign-in' }
    : { type: 'edit-response', draft: { ...response.draft, timeline: 'Edited after sign-in' } };

  const storage = window.sessionStorage;
  const slot = `ai-market:continuity:${scope.flowId}`;

  afterEach(() => {
    storage.removeItem(slot);
  });

  it.each([
    'removed', 'removed before verification', 'already missing', 'replaced', 'replaced before cutoff',
    'revised', 'withdrawn', 'rotated at the same revision', 'released', 'discarded', 'revoked', 'nested expiry',
  ] as const)(
    'fences draft recovery when the native slot or binding is %s', outcome => {
      const f = fixture(scope);
      let bindingCurrent = true;
      const { options } = f;
      const admission = { operation: 'start' as const, credential, key, authOwner: 0 };
      const isCurrentBinding = () => bindingCurrent;
      const opened = scope.kind === 'listing'
        ? openListingCheckpoint({ ...admission, options: { ...options, scope }, streamQuestion: vi.fn() }, null, isCurrentBinding)
        : openRespondCheckpoint({ ...admission, options: { ...options, scope } }, null, isCurrentBinding);
      if (!opened || !('checkpoint' in opened)) throw new Error('Checkpoint failed to open');
      const { checkpoint } = opened;
      const { draft } = prepareDraft(scope, checkpoint, edit);
      const sealed = storage.getItem(slot);
      if (outcome === 'already missing') {
        storage.removeItem(slot);
        f.setTime(startedAt + hour);
      }

      let successor: string | null = null;
      let nestedRead: ReturnType<typeof checkpoint.read> | undefined;
      if (outcome !== 'removed before verification') {
        // Reenter on the final ownership check, after it reads the sealed copy.
        f.authorization.mockReturnValueOnce(f.grant).mockReturnValueOnce(f.grant);
      }
      f.authorization.mockImplementationOnce(() => {
        if (outcome === 'replaced' || outcome === 'replaced before cutoff') {
          const next = ready(openCheckpoint(options, 'restore', credential, key));
          accept(next, laterEdit);
          successor = storage.getItem(slot);
          next.release();
        } else if (outcome === 'revised') {
          accept(checkpoint, laterEdit);
          successor = storage.getItem(slot);
        } else if (outcome === 'released') {
          checkpoint.release();
        } else if (outcome === 'discarded') {
          expect(checkpoint.discard()).toEqual({ status: 'revoked', cleanupPending: false });
        } else if (outcome === 'revoked') {
          f.authorization.mockReturnValueOnce({ status: 'revoked' });
          nestedRead = checkpoint.read();
        } else {
          storage.removeItem(slot);
          if (outcome === 'withdrawn') bindingCurrent = false;
          if (outcome === 'rotated at the same revision') f.grant.sessionGeneration = 'rotated';
        }
        if (outcome === 'withdrawn') {
          f.setTime(startedAt + hour);
        } else if (outcome !== 'replaced before cutoff') {
          f.grant.expiresAt = startedAt + 1;
          f.setTime(f.grant.expiresAt);
        }
        if (outcome === 'nested expiry' || outcome === 'withdrawn'
          || outcome === 'rotated at the same revision' || outcome === 'replaced') {
          nestedRead = checkpoint.read();
        }
        return f.grant;
      });

      const expired = { status: 'expired', cleanupPending: false };
      const expiredDraft = { ...expired, unsentDraft: draft };
      expect(checkpoint.read()).toEqual({
        removed: expiredDraft,
        'removed before verification': expired,
        'already missing': expired,
        replaced: expired,
        'replaced before cutoff': { status: 'conflict' },
        revised: { status: 'conflict' },
        withdrawn: expired,
        'rotated at the same revision': expired,
        released: { status: 'unavailable' },
        discarded: { status: 'revoked', cleanupPending: false },
        revoked: { status: 'revoked', cleanupPending: false },
        'nested expiry': expiredDraft,
      }[outcome]);
      expect(storage.getItem(slot)).toBe(outcome === 'released' ? sealed : successor);
      if (outcome === 'revised') {
        f.grant.expiresAt = startedAt + hour;
        const draft = laterEdit.type === 'edit-question' ? { question: laterEdit.question } : laterEdit.draft;
        expect(checkpoint.read()).toEqual({ ...expired, unsentDraft: draft });
      }
      if (outcome === 'revoked') expect(nestedRead).toEqual({ status: 'revoked', cleanupPending: false });
      if (outcome === 'nested expiry') expect(nestedRead).toEqual(expiredDraft);
      if (outcome === 'withdrawn' || outcome === 'rotated at the same revision' || outcome === 'replaced') {
        expect(nestedRead).toEqual(expired);
      }
      if (outcome === 'removed') {
        expect(openCheckpoint(options, 'restore', credential, key)).toEqual({ status: 'expired' });
        expect(checkpoint.accept(laterEdit)).toEqual({ status: 'expired' });
      }
      if (outcome === 'withdrawn') {
        bindingCurrent = true;
        expect(checkpoint.read()).toEqual(expired);
      }
      checkpoint.release();
    },
  );

  describe.each([['first', 2], ['final', 4]] as const)('%s ownership check', (_, confirmingRead) => {
    it.each([
      { event: 'cutoff', timeAfterLookup: startedAt + hour },
      { event: 'before cutoff', timeAfterLookup: startedAt + hour - 1 },
      { event: 'clock loss, then before cutoff', clockRestoredAt: startedAt + hour - 1 },
      { event: 'clock loss, then cutoff', clockRestoredAt: startedAt + hour },
      { event: 'clock loss, replacement, then cutoff', clockRestoredAt: startedAt + hour, replace: true },
    ])('rechecks a verified copy that becomes vacant ($event)', ({ timeAfterLookup, clockRestoredAt, replace }) => {
      const f = fixture(scope);
      const checkpoint = ready(openCheckpoint(f.options, 'start', credential, key));
      const { draft } = prepareDraft(scope, checkpoint, edit);
      const cutoff = startedAt + hour;
      f.setTime(cutoff - 1);
      for (let check = 0; check < confirmingRead / 2; check++) {
        f.authorization.mockReturnValueOnce(f.grant);
      }
      f.authorization.mockImplementationOnce(() => {
        storage.removeItem(slot);
        return f.grant;
      });

      const getItem = Storage.prototype.getItem;
      let reads = 0;
      // Only the clock changes around the native lookup. Authorization removes the copy.
      const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
        const value = getItem.call(this, name);
        if (this === storage && name === slot && ++reads === confirmingRead) {
          f.setTime(timeAfterLookup);
        }
        return value;
      });
      let result: ReturnType<typeof checkpoint.read>;
      try {
        result = checkpoint.read();
      } finally {
        spy.mockRestore();
      }

      const conflict = { status: 'conflict' };
      const expired = { status: 'expired', unsentDraft: draft, cleanupPending: false };
      const expected = timeAfterLookup === undefined ? { status: 'unavailable' }
        : timeAfterLookup === cutoff ? expired : conflict;
      expect(result).toEqual(expected);
      expect(checkpoint.read()).toEqual(expected);
      expect(storage.getItem(slot)).toBeNull();
      let replacement: string | null = null;
      if (replace) {
        f.setTime(cutoff - 1);
        const successor = ready(openCheckpoint(f.options, 'start', credential, key));
        accept(successor, laterEdit);
        replacement = storage.getItem(slot);
        expect(replacement).not.toBeNull();
        successor.release();
      }
      if (clockRestoredAt !== undefined) {
        f.setTime(clockRestoredAt);
        const restored = replace ? { status: 'expired', cleanupPending: false }
          : clockRestoredAt === cutoff ? expired : conflict;
        expect(checkpoint.read()).toEqual(restored);
        expect(checkpoint.read()).toEqual(restored);
      }
      expect(storage.getItem(slot)).toBe(replacement);
      checkpoint.release();
    });
  });

  it.each(['cutoff', 'clock loss'] as const)('checks for %s after the final native ownership read', event => {
    const f = fixture(scope);
    const getItem = Storage.prototype.getItem;
    const checkpoint = ready(openCheckpoint(f.options, 'start', credential, key));
    const live = prepareDraft(scope, checkpoint, edit);
    const sealed = storage.getItem(slot);
    const cutoff = startedAt + hour;
    f.setTime(cutoff - 1);
    let reads = 0;
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, name) {
      const value = getItem.call(this, name);
      if (this === storage && name === slot && ++reads === 4) {
        f.setTime(event === 'cutoff' ? cutoff : undefined);
      }
      return value;
    });
    try {
      const expired = { status: 'expired', cleanupPending: false };
      const expiredDraft = { ...expired, unsentDraft: live.draft };
      const result = checkpoint.read();
      spy.mockRestore();
      if (event === 'clock loss') {
        expect(reads).toBe(4);
        expect(result).toEqual({ status: 'unavailable' });
        expect(storage.getItem(slot)).toBe(sealed);
        f.setTime(cutoff - 1);
        expect(read(checkpoint)).toEqual(live);
        f.setTime(cutoff);
        expect(checkpoint.read()).toEqual(expiredDraft);
      } else {
        expect(reads).toBe(5); // Four verification reads and expiry cleanup.
        expect(result).toEqual(expiredDraft);
      }
      expect(storage.getItem(slot)).toBeNull();
      f.setTime(undefined);
      expect(checkpoint.read()).toEqual(expired);
      f.setTime(cutoff);
      expect(checkpoint.read()).toEqual(expiredDraft);
    } finally {
      spy.mockRestore();
      checkpoint.release();
    }
  });
});
