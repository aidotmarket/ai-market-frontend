'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { discardRequestIntent, requestAuthHref, verifiedRegistrationIntent } from '@/lib/request-auth-return';
import { verifyEmail } from '@/api/auth';
import { getConnectorStatus } from '@/api/connector-oauth';
import { connectorRequestPath, initiateConnectorContinuation, readConnectorContinuation } from '@/lib/aim-data-continuation';

function VerifyEmailInner() {
  const params = useSearchParams();
  const token = params.get('token');
  const [state, setState] = useState<'loading' | 'success' | 'error'>('loading');
  const [message, setMessage] = useState('');
  const [continuation, setContinuation] = useState('');
  const [intent, setIntent] = useState<string>();

  useEffect(() => {
    if (!token) {
      setState('error');
      setMessage('This link is incomplete. Open the latest email from us, or request a new one from the sign-in page.');
      return;
    }
    verifyEmail(token)
      .then(async (r) => {
        await getConnectorStatus().catch(() => false);
        const saved = readConnectorContinuation();
        const redirect = saved ? connectorRequestPath(saved.request) : '';
        if (redirect) initiateConnectorContinuation(redirect);
        setContinuation(redirect);
        if (!redirect) setIntent(await verifiedRegistrationIntent(token));
        setState('success');
        setMessage(r?.message || 'Your email is verified.');
      })
      .catch(() => {
        setState('error');
        setMessage('This link is invalid or has expired. Please request a new one from the sign-in page.');
      });
  }, [token]);

  return (
    <div className="flex min-h-[calc(100vh-10rem)] items-center justify-center px-4 py-12">
      <div className="w-full max-w-md text-center">
        <h1 className="text-2xl font-bold mb-6">Email verification</h1>
        {state === 'loading' && <p className="text-gray-600">Verifying your email...</p>}
        {state === 'success' && (
          <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-6 text-sm text-green-700">
            <p className="font-medium mb-2">You&apos;re verified</p>
            <p>{message}</p>
            {!continuation && !intent && <p>Return to the app you were connecting and start again.</p>}
            <Link href={intent ? requestAuthHref('/login', intent) : continuation ? `/login?redirect=${encodeURIComponent(continuation)}` : '/login'} className="mt-4 inline-block font-medium underline">Sign in</Link>
            {intent && (
              <Link href="/listings" onClick={() => discardRequestIntent(intent)} className="mt-4 block underline">
                Cancel data request
              </Link>
            )}
          </div>
        )}
        {state === 'error' && (
          <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-6 text-sm text-red-700">
            <p>{message}</p>
            <Link href="/login" className="mt-4 inline-block font-medium underline">Back to sign in</Link>
          </div>
        )}
      </div>
    </div>
  );
}

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={null}>
      <VerifyEmailInner />
    </Suspense>
  );
}
