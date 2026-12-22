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

describe('listing recovery copy changed in review round 2', () => {
  const notKept = { en: /will not be kept when you sign in/, es: /no se conservará(n)? al iniciar sesión/i, 'zh-Hans': /登录后不会保留/ } as const;
  const savedForSignIn = { en: /saved for sign-in/i, es: /se guarda(n)? para iniciar sesión/i, 'zh-Hans': /为登录而保存/ } as const;
  const nothingToCopy = { en: /copy/i, es: /copiar|cópia/i, 'zh-Hans': /复制/ } as const;

  it.each(ANONYMOUS_ALLAI_LOCALES)('says anonymous conflict text will not be kept at sign-in, in both variants (%s)', locale => {
    const copy = anonymousAllAIResources(locale).listingRecovery;
    for (const line of [copy.writerConflict, copy.writerConflictReloaded]) {
      expect(line).toMatch(notKept[locale]);
      expect(line).not.toMatch(savedForSignIn[locale]);
    }
  });

  it.each(ANONYMOUS_ALLAI_LOCALES)('no longer says there is nothing to copy when Q&A has ended (%s)', locale => {
    expect(anonymousAllAIResources(locale).listingRecovery.qaEnded).not.toMatch(nothingToCopy[locale]);
  });

  it.each(ANONYMOUS_ALLAI_LOCALES)('names the same sign-in choice the button shows in the sign-in notice (%s)', locale => {
    const copy = anonymousAllAIResources(locale).listingRecovery;
    expect(copy.signInNotStarted).toContain(copy.sellerSignIn);
    expect(copy.publicListingDetails.trim()).not.toBe('');
  });
});
