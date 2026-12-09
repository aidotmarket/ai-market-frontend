'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/components/Toast';
import { validateListingRedirect, validateRedirect } from '@/lib/redirect';
import { connectorRequestPath, initiateConnectorContinuation, readConnectorContinuation } from '@/lib/aim-data-continuation';
import { AxiosError } from 'axios';
import { discardRequestIntent, prepareRequestIntent, requestAuthHref, requestIntentRef } from '@/lib/request-auth-return';
import OAuthButtons from '@/components/OAuthButtons';
import VersionedTermsCopy from '@/components/legal/VersionedTermsCopy';
import { CARD_REGISTER_CHECKOUT } from '@/components/legal/terms12Copy';

export default function RegisterForm() {
  const searchParams = useSearchParams();
  const register = useAuthStore((s) => s.register);
  const { toast } = useToast();

  const rawRedirect = searchParams.get('redirect');
  const intent = requestIntentRef(rawRedirect, searchParams.get('request_intent'));
  let validatedRedirect = '';
  try {
    validatedRedirect = validateRedirect(rawRedirect, '');
  } catch {
    // Treat malformed encoded redirects like any other unsafe redirect.
  }
  const listingRedirect = validateListingRedirect(validatedRedirect);
  const isListingRedirect = Boolean(listingRedirect);
  const [connectorRedirect, setConnectorRedirect] = useState('');
  useEffect(() => {
    const connector = readConnectorContinuation();
    setConnectorRedirect(connector ? connectorRequestPath(connector.request) : '');
  }, []);
  const continuationRedirect = validatedRedirect || connectorRedirect;
  useEffect(() => {
    initiateConnectorContinuation(continuationRedirect);
  }, [continuationRedirect]);
  const loginHref = intent ? requestAuthHref('/login', intent) : continuationRedirect
    ? `/login?redirect=${encodeURIComponent(continuationRedirect)}`
    : '/login';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [verifySentTo, setVerifySentTo] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      setLoading(false);
      return;
    }

    try {
      const account = await register(email, password, firstName || undefined, lastName || undefined, 'buyer', undefined);
      if (account) await prepareRequestIntent(intent, 'register', { email, accountId: account.id });
      toast('Account created. Check your email to verify your account.', 'success');
      setVerifySentTo(email);
    } catch (err) {
      if (err instanceof AxiosError) {
        setError(typeof err.response?.data?.detail === 'string' ? err.response?.data?.detail : 'Registration failed.');
      } else {
        setError('An unexpected error occurred.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-[calc(100vh-10rem)] items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold text-center mb-8">Create your account</h1>

        {searchParams.get('redirect')?.includes('/requests/new') && (
          <div className="rounded-lg bg-[#E8EAF6] border border-[#C5CAE9] px-4 py-3 text-sm text-[#3F51B5] mb-4">
            We need an account so we can reach out to you with offers that match your requirements. After you verify your email and sign in, you can review and save your draft.
          </div>
        )}

        {isListingRedirect && (
          <div className="rounded-lg bg-[#E8EAF6] border border-[#C5CAE9] px-4 py-3 text-sm text-[#3F51B5] mb-4">
            <p>
              Creating an account or signing in does not charge you. After you sign in, you will return to this listing. <VersionedTermsCopy legacy="Checkout shows the final total, including payment-provider costs and applicable tax, before you choose whether to confirm." terms12={CARD_REGISTER_CHECKOUT} />
            </p>
            <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
              <Link href={listingRedirect} prefetch={false} className="underline font-medium">Back to listing</Link>
              <Link href="/pricing" className="underline font-medium">Pricing</Link>
              <Link href={`/legal/terms?redirect=${encodeURIComponent(listingRedirect)}#fees`} className="underline font-medium">Fees and terms</Link>
            </p>
          </div>
        )}

        <OAuthButtons mode="register" redirect={rawRedirect} intent={intent} email={email} />

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {verifySentTo && (
            <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-700">
              Account created. We sent a verification link to {verifySentTo}. Please verify, then{' '}
              <Link href={loginHref} className="underline font-medium">sign in</Link>.
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="firstName" className="block text-sm font-medium text-gray-700 mb-1">
                First name
              </label>
              <input
                id="firstName"
                type="text"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
              />
            </div>
            <div>
              <label htmlFor="lastName" className="block text-sm font-medium text-gray-700 mb-1">
                Last name
              </label>
              <input
                id="lastName"
                type="text"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
              />
            </div>
          </div>

          <div>
            <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
              Email
            </label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
              placeholder="you@company.com"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-1">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
              placeholder="Minimum 8 characters"
            />
          </div>

          <div>
            <label htmlFor="confirmPassword" className="block text-sm font-medium text-gray-700 mb-1">
              Confirm password
            </label>
            <input
              id="confirmPassword"
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
              placeholder="Re-enter your password"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center"
          >
            {loading ? (
              <>
                <svg className="animate-spin -ml-1 mr-2 h-4 w-4 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                </svg>
                Creating account...
              </>
            ) : (
              'Create account'
            )}
          </button>

          <p className="text-center text-sm text-gray-500">
            Want to sell data? You can enable selling from your dashboard after you sign up.
          </p>
        </form>

        <p className="mt-6 text-center text-sm text-gray-500">
          Already have an account?{' '}
          <Link href={loginHref} className="text-[#3F51B5] hover:underline">
            Sign in
          </Link>
        </p>
        {intent && (
          <Link href="/listings" onClick={() => discardRequestIntent(intent)} className="mt-4 block text-center text-sm text-[#3F51B5] underline">
            Cancel data request
          </Link>
        )}
      </div>
    </div>
  );
}
