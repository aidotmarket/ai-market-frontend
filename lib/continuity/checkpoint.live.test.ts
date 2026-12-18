// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { openLiveCheckpoint, type CheckpointOptions, type FlowScope } from './checkpoint';
import type { Action } from './state';

const requestId = '93e964d3-832b-4443-98ce-79fc1c3fbaf0';
const scopes: FlowScope[] = [
  { kind: 'listing', resourceId: 'listing-a', destination: '/listings/alpha', flowId: 'listing', visitId: 'visit', generation: 'gen' },
  { kind: 'respond', resourceId: requestId, destination: `/requests/${requestId}`, flowId: 'respond', visitId: 'visit', generation: 'gen' },
];

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

function fixture(scope: FlowScope) {
  const slot = `ai-market:continuity:${scope.flowId}`;
  const credential = 'ab'.repeat(32);
  const key = new Uint8Array(32).fill(5);
  const grant = { status: 'active' as const, scope, credential, accountId: 'owner', sessionGeneration: 'session',
    startedAt: 100, expiresAt: 200, minimumRevision: 0 };
  let time: number | undefined = grant.startedAt;
  const authorization = vi.fn<CheckpointOptions['authorization']>(() => grant);
  const authorizationTime = vi.fn(() => time);
  const options = { storage: sessionStorage, scope, authorization, authorizationTime };
  const open = (operation: 'start' | 'restore') => {
    const result = openLiveCheckpoint(options, operation, credential, key);
    if (result.status !== 'ready') throw new Error(result.status);
    return result.checkpoint;
  };
  const edit: Action = scope.kind === 'listing' ? { type: 'edit-question', question: 'Private content' }
    : { type: 'edit-response', draft: { proposal: 'Private content', proposedPrice: '0.', timeline: '  exact  ', open: true } };
  const checkpoint = open('start');
  const result = checkpoint.accept(edit);
  if (result.status !== 'accepted') throw new Error(result.status);
  return { slot, grant, authorization, authorizationTime, checkpoint, edit, open, draft: result.snapshot.draft,
    setTime: (value: number | undefined) => { time = value; } };
}

describe.each(scopes)('$kind live expiry', scope => {
  it('distinguishes a sealed change from a write withheld before replacement', () => {
    const f = fixture(scope);
    const sealed = sessionStorage.getItem(f.slot);
    const edit = scope.kind === 'listing' ? { type: 'edit-question', question: 'New question' } as const
      : { type: 'edit-response', draft: { proposal: 'New quote', proposedPrice: '', timeline: '', open: true } } as const;
    f.authorizationTime.mockReturnValueOnce(f.grant.startedAt).mockReturnValueOnce(undefined);
    expect(f.checkpoint.accept(edit)).toEqual({ status: 'unavailable' });
    expect(sessionStorage.getItem(f.slot)).toBe(sealed);
    f.authorizationTime.mockReturnValueOnce(f.grant.startedAt).mockReturnValueOnce(f.grant.startedAt).mockReturnValueOnce(undefined);
    expect(f.checkpoint.accept(edit)).toEqual({ status: 'unavailable', committed: true });
    expect(sessionStorage.getItem(f.slot)).not.toBe(sealed);
    expect(f.checkpoint.read()).toMatchObject({
      status: 'active', automaticSend: 'disarmed', snapshot: {
        revision: 2, draft: scope.kind === 'listing' ? { question: 'New question' } : { proposal: 'New quote' },
      },
    });
  });

  it.each(['owned copy', 'successor'] as const)('latches bare expiry in the writer and leaves reader cleanup for the %s', copy => {
    const f = fixture(scope);
    const sealed = sessionStorage.getItem(f.slot);
    f.authorization.mockReturnValueOnce({ status: 'expired' });
    expect(f.checkpoint.accept(f.edit)).toEqual({ status: 'expired' });
    expect(sessionStorage.getItem(f.slot)).toBe(sealed);
    if (copy === 'successor') {
      const successor = f.open('restore');
      const edit = scope.kind === 'listing' ? { type: 'edit-question', question: 'Successor question' } as const
        : { type: 'edit-response', draft: { proposal: 'Successor quote', proposedPrice: '', timeline: '', open: true } } as const;
      expect(successor.accept(edit).status).toBe('accepted');
      successor.release();
    }
    const currentSeal = sessionStorage.getItem(f.slot);
    expect(f.checkpoint.accept(f.edit)).toEqual({ status: 'expired' });
    expect(f.checkpoint.read()).toEqual({ status: 'expired', cleanupPending: false });
    expect(sessionStorage.getItem(f.slot)).toBe(copy === 'successor' ? currentSeal : null);
    f.setTime(f.grant.expiresAt);
    expect(f.checkpoint.read()).toEqual({ status: 'expired', cleanupPending: false });
  });

  it('lets the reader retire the exact seal after a writer reaches cutoff', () => {
    const f = fixture(scope);
    const sealed = sessionStorage.getItem(f.slot);
    f.setTime(f.grant.expiresAt);
    expect(f.checkpoint.accept(f.edit)).toEqual({ status: 'expired' });
    expect(sessionStorage.getItem(f.slot)).toBe(sealed);
    expect(f.checkpoint.read()).toEqual({ status: 'expired', unsentDraft: f.draft, cleanupPending: false });
    expect(sessionStorage.getItem(f.slot)).toBeNull();
    f.setTime(undefined);
    expect(f.checkpoint.read()).toEqual({ status: 'unavailable', clockUnavailable: true });
    f.setTime(f.grant.expiresAt);
    expect(f.checkpoint.read()).toEqual({ status: 'expired', unsentDraft: f.draft, cleanupPending: false });
    f.authorization.mockReturnValueOnce({ status: 'unavailable' });
    expect(f.checkpoint.read()).toEqual({ status: 'expired', cleanupPending: false });
    expect(f.checkpoint.read()).toEqual({ status: 'expired', cleanupPending: false });
  });

  it('requires a usable clock after the exact-copy expiry lookup', () => {
    const f = fixture(scope);
    const sealed = sessionStorage.getItem(f.slot);
    f.setTime(f.grant.expiresAt);
    const getItem = Storage.prototype.getItem;
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementationOnce(function (this: Storage, key: string) {
      f.setTime(undefined);
      return getItem.call(this, key);
    });
    expect(f.checkpoint.read()).toEqual({ status: 'unavailable', clockUnavailable: true });
    read.mockRestore();
    expect(sessionStorage.getItem(f.slot)).toBe(sealed);
    expect(f.checkpoint.read()).toEqual({ status: 'unavailable', clockUnavailable: true });
    f.setTime(f.grant.expiresAt - 1);
    expect(f.checkpoint.read()).toMatchObject({ status: 'active', automaticSend: 'disarmed' });
    f.setTime(f.grant.expiresAt);
    expect(f.checkpoint.read()).toEqual({ status: 'expired', unsentDraft: f.draft, cleanupPending: false });
  });

  it('lets the current revision recover after a superseded handle reaches cutoff first', () => {
    const f = fixture(scope);
    const successor = f.open('restore');
    const edit = scope.kind === 'listing' ? { type: 'edit-question', question: 'Successor question' } as const
      : { type: 'edit-response', draft: { proposal: 'Successor quote', proposedPrice: '50', timeline: '', open: true } } as const;
    const saved = successor.accept(edit);
    if (saved.status !== 'accepted') throw new Error(saved.status);
    const sealed = sessionStorage.getItem(f.slot);
    f.setTime(f.grant.expiresAt);
    expect(f.checkpoint.read()).toEqual({ status: 'expired', cleanupPending: false });
    expect(sessionStorage.getItem(f.slot)).toBe(sealed);
    expect(successor.read()).toEqual({ status: 'expired', unsentDraft: saved.snapshot.draft, cleanupPending: false });
  });

  it.each(['absent grant', 'bare expiry', 'account change', 'generation change', 'revision floor', 'revocation',
    'discard', 'release', 'replacement', 'vacancy'] as const)('suppresses recovery after %s', transition => {
    const f = fixture(scope);
    f.setTime(undefined);
    expect(f.checkpoint.read()).toEqual({ status: 'unavailable', clockUnavailable: true });
    const sealed = sessionStorage.getItem(f.slot)!;
    const successor = `${sealed}\n`;
    switch (transition) {
      case 'absent grant': f.authorization.mockReturnValueOnce({ status: 'unavailable' }); break;
      case 'bare expiry': f.authorization.mockReturnValueOnce({ status: 'expired' }); break;
      case 'account change':
        sessionStorage.setItem(f.slot, successor);
        f.authorization.mockReturnValueOnce({ ...f.grant, accountId: 'successor' });
        break;
      case 'generation change': f.authorization.mockReturnValueOnce({ ...f.grant, sessionGeneration: 'successor' }); break;
      case 'revision floor': f.authorization.mockReturnValueOnce({ ...f.grant, minimumRevision: 10 }); break;
      case 'revocation':
        sessionStorage.setItem(f.slot, successor);
        f.authorization.mockReturnValueOnce({ status: 'revoked' });
        break;
      case 'discard': f.checkpoint.discard(); break;
      case 'release': f.checkpoint.release(); break;
      case 'replacement': sessionStorage.setItem(f.slot, successor); break;
      case 'vacancy': sessionStorage.removeItem(f.slot); break;
    }
    expect(f.checkpoint.read()).not.toHaveProperty('unsentDraft');
    f.setTime(f.grant.expiresAt);
    expect(f.checkpoint.read()).not.toHaveProperty('unsentDraft');
    if (['replacement', 'account change', 'revocation'].includes(transition)) {
      expect(sessionStorage.getItem(f.slot)).toBe(successor);
    }
  });
});
