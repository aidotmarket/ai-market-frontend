// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearProblemDraftsOnLogout, problemDraftGeneration, problemDraftKey } from './order-problem-draft';

afterEach(() => { vi.restoreAllMocks(); sessionStorage.clear(); });

describe('order problem report draft storage', () => {
  it('keys a draft by account and order', () => {
    expect(problemDraftKey('user-1', 'order-1')).toBe('aim.order-problem-report.v1:["user-1","order-1"]');
    expect(problemDraftKey('user-1', 'order-1')).not.toBe(problemDraftKey('user-1","order-1', ''));
  });

  it('on sign-out removes every draft, keeps other keys and advances the generation', () => {
    sessionStorage.setItem(problemDraftKey('a', '1'), 'x');
    sessionStorage.setItem(problemDraftKey('b', '2'), 'y');
    sessionStorage.setItem('aim.other', 'kept');
    const before = problemDraftGeneration();
    clearProblemDraftsOnLogout();
    expect(problemDraftGeneration()).toBe(before + 1);
    expect(Object.keys(sessionStorage)).toEqual(['aim.other']);
  });

  it('still advances the generation when storage throws', () => {
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => { throw new Error('denied'); });
    const before = problemDraftGeneration();
    expect(() => clearProblemDraftsOnLogout()).not.toThrow();
    expect(problemDraftGeneration()).toBe(before + 1);
  });
});
