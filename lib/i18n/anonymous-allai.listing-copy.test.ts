import { describe, expect, it } from 'vitest';
import { ANONYMOUS_ALLAI_LOCALES, anonymousAllAIResources } from './anonymous-allai';

const signInWords = { en: /sign-in|sign in/i, es: /iniciar sesión|inicio de sesión/i, 'zh-Hans': /登录/ } as const;

describe('listing recovery conflict and session copy', () => {
  it.each(ANONYMOUS_ALLAI_LOCALES)('gives signed-in customers conflict wording without sign-in (%s)', locale => {
    const copy = anonymousAllAIResources(locale).listingRecovery;
    for (const line of [copy.writerConflictSignedIn, copy.writerConflictReloadedSignedIn]) {
      expect(line.trim()).not.toBe('');
      expect(line).not.toMatch(signInWords[locale]);
    }
    expect(copy.writerConflict).toMatch(signInWords[locale]);
    expect(copy.writerConflictReloaded).toMatch(signInWords[locale]);
  });

  it.each(ANONYMOUS_ALLAI_LOCALES)('has four distinct, non-empty session status lines (%s)', locale => {
    const copy = anonymousAllAIResources(locale).listingRecovery;
    const lines = [copy.qaEndedWithDraft, copy.qaEnded, copy.qaUnavailableWithText, copy.qaUnavailable];
    expect(lines.every(line => line.trim().length > 0)).toBe(true);
    expect(new Set(lines).size).toBe(4);
  });
});
