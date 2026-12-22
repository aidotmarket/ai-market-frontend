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

  it.each(ANONYMOUS_ALLAI_LOCALES)('keeps the public details label non-empty (%s)', locale => {
    expect(anonymousAllAIResources(locale).listingRecovery.publicListingDetails.trim()).not.toBe('');
  });
});

describe('listing recovery copy changed in review round 3', () => {
  const exact = {
    en: 'Sign-in or registration did not start. Your question is still here. Choose an option below to try again.',
    es: 'El inicio de sesión o el registro no ha comenzado. Tu pregunta sigue aquí. Elige una de las opciones de abajo para intentarlo de nuevo.',
    'zh-Hans': '登录或注册未开始。你的问题仍在这里。请选择下方的一个选项重试。',
  } as const;
  const tryAgain = { en: /Choose an option below to try again\.$/, es: /Elige una de las opciones de abajo para intentarlo de nuevo\.$/,
    'zh-Hans': /请选择下方的一个选项重试。$/ } as const;
  const registration = { en: /registration/, es: /registro/, 'zh-Hans': /注册/ } as const;

  it.each(ANONYMOUS_ALLAI_LOCALES)('says the sign-in notice truthfully for either entry the customer chose (%s)', locale => {
    const copy = anonymousAllAIResources(locale).listingRecovery;
    expect(copy.signInNotStarted).toBe(exact[locale]);
    // One neutral sentence for both buttons: it names neither label, so it is never wrong about the one pressed.
    expect(copy.signInNotStarted).toMatch(tryAgain[locale]);
    expect(copy.signInNotStarted).toMatch(signInWords[locale]);
    expect(copy.signInNotStarted).toMatch(registration[locale]);
    expect(copy.signInNotStarted).not.toContain(copy.sellerSignIn === '登录' ? '“登录”' : copy.sellerSignIn);
    expect(copy.signInNotStarted).not.toContain(copy.sellerSignUp);
  });
});
