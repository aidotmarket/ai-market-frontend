'use client';

import { Suspense, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { resumeAuthContinuation } from '@/lib/aim-data-continuation';
import { REQUEST_FORM_PATH } from '@/lib/request-prefill';
import { consumeRequestAuthReturn, finishMagicRequestIntent } from '@/lib/request-auth-return';
import { authSessionOwner, isAuthSessionOwner } from '@/lib/auth-session-owner';
import TwoFactorChallenge from '@/components/TwoFactorChallenge';
import { useAuthStore } from '@/store/auth';

function MagicLinkVerifyContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const magicLinkVerify = useAuthStore((s) => s.magicLinkVerify);
  const pendingTwoFactor = useAuthStore((s) => s.pendingTwoFactor);
  const calledRef = useRef(false);
  const landedAt = useRef(0);
  const finish = async () => {
    if (!landedAt.current) return;
    const owner = authSessionOwner();
    const { user, isAuthenticated } = useAuthStore.getState();
    const continuation = resumeAuthContinuation(null, '');
    if (isAuthenticated && user) {
      if (!continuation && await finishMagicRequestIntent(user, landedAt.current)) {
        router.replace(REQUEST_FORM_PATH);
        return;
      }
      if (!isAuthSessionOwner(owner) || !landedAt.current) return;
      router.replace(consumeRequestAuthReturn('email', continuation || '/listings', user.email));
      return;
    }
    router.replace(continuation || '/listings');
  };

  useEffect(() => {
    if (calledRef.current) return;
    calledRef.current = true;

    const token = searchParams.get('token');
    if (!token) {
      router.replace('/login?error=invalid_link');
      return;
    }

    landedAt.current = Date.now();
    magicLinkVerify(token)
      .then((result) => {
        if (!result.requiresTwoFactor) {
          void finish();
        }
      })
      .catch(() => {
        router.replace('/login?error=magic_link_failed');
      });
  }, [searchParams, router, magicLinkVerify]);

  if (pendingTwoFactor) {
    return (
      <div className="flex min-h-[calc(100vh-10rem)] items-center justify-center px-4">
        <TwoFactorChallenge onVerified={finish} cancelLabel="Cancel sign-in" onAbandoned={() => {
          // A pre-auth challenge does not disclose the account. Abandon this
          // callback without invalidating another account's pending intent.
          landedAt.current = 0;
        }} />
      </div>
    );
  }

  return (
    <div className="flex min-h-[calc(100vh-10rem)] items-center justify-center px-4">
      <div className="text-center">
        <svg className="animate-spin h-8 w-8 text-[#3F51B5] mx-auto mb-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
        </svg>
        <p className="text-sm text-gray-600">Completing sign in...</p>
      </div>
    </div>
  );
}

export default function MagicLinkVerifyPage() {
  return (
    <Suspense fallback={<div>Loading...</div>}>
      <MagicLinkVerifyContent />
    </Suspense>
  );
}
