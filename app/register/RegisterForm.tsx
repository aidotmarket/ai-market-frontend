'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/components/Toast';
import { validateListingRedirect, validateRedirect } from '@/lib/redirect';
import { connectorRequestPath, initiateConnectorContinuation, readConnectorContinuation } from '@/lib/aim-data-continuation';
import { LISTING_LOGIN_CONTINUATION_PARAM, listingAuthContinuationHref } from '@/lib/request-auth-return';
import {
  beginListingSellerRegistration, failListingSellerRegistration, noteListingSellerRegistration,
  observeListingSellerDraftRoute, switchListingSellerToLogin,
} from '@/lib/continuity/listing-seller-draft';
import { AxiosError } from 'axios';
import OAuthButtons from '@/components/OAuthButtons';
import VersionedTermsCopy from '@/components/legal/VersionedTermsCopy';
import { CARD_REGISTER_CHECKOUT } from '@/components/legal/terms12Copy';

export default function RegisterForm() {
  const searchParams = useSearchParams();
  const register = useAuthStore((s) => s.register);
  const { toast } = useToast();

  const rawRedirect = searchParams.get('redirect');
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
  // An explicit listing-local marker from /login survives the sign-up hop (OAuth and the way back).
  const listingContinuation = searchParams.get(LISTING_LOGIN_CONTINUATION_PARAM);
  const loginHref = listingAuthContinuationHref('/login', rawRedirect, listingContinuation) || (continuationRedirect
    ? `/login?redirect=${encodeURIComponent(continuationRedirect)}`
    : '/login');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sellerQuestionDiscarded, setSellerQuestionDiscarded] = useState(false);
  const [verifySentTo, setVerifySentTo] = useState('');
  const awaitingListingVerification = isListingRedirect && Boolean(verifySentTo);
  const pending = useRef<{ attempt?: symbol } | null>(null);

  useLayoutEffect(() => {
    setLoading(false);
    setVerifySentTo('');
    setSellerQuestionDiscarded(false);
    observeListingSellerDraftRoute('/register', new URLSearchParams({ redirect: rawRedirect ?? '' }).toString());
    return () => {
      failListingSellerRegistration(pending.current?.attempt, false);
      pending.current = null;
    };
  }, [rawRedirect]);

  const switchToLogin = (event: { preventDefault: () => void }) => {
    if (pending.current || !switchListingSellerToLogin(listingRedirect)) event.preventDefault();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending.current || awaitingListingVerification) return;
    setError('');

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    const request = { attempt: beginListingSellerRegistration(listingRedirect) };
    pending.current = request;
    setLoading(true);
    try {
      const registered = await register(email, password, firstName || undefined, lastName || undefined, 'buyer', undefined);
      if (pending.current !== request) return;
      if (noteListingSellerRegistration(request.attempt, registered)) setSellerQuestionDiscarded(true);
      toast('Account created. Check your email to verify your account.', 'success');
      setVerifySentTo(email);
    } catch (err) {
      if (pending.current !== request) return;
      const status = err instanceof AxiosError ? err.response?.status : undefined;
      if (failListingSellerRegistration(request.attempt, status !== undefined && status >= 400 && status < 500 && status !== 408)) {
        setSellerQuestionDiscarded(true);
      }
      if (err instanceof AxiosError) {
        setError(typeof err.response?.data?.detail === 'string' ? err.response?.data?.detail : 'Registration failed.');
      } else {
        setError('An unexpected error occurred.');
      }
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setLoading(false);
      }
    }
  };

  return (
    <div className="flex min-h-[calc(100vh-10rem)] items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold text-center mb-8">Create your account</h1>

        {searchParams.get('redirect')?.includes('/requests/new') && (
          <div className="rounded-lg bg-[#E8EAF6] border border-[#C5CAE9] px-4 py-3 text-sm text-[#3F51B5] mb-4">
            We need an account so we can reach out to you with offers that match your requirements. After sign-up, allAI will walk you through submitting a data request to the marketplace.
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
              <Link href={`/legal/terms?redirect=${encodeURIComponent(listingRedirect)}#fees`} target="_blank" rel="noopener noreferrer" className="underline font-medium">Fees and terms</Link>
            </p>
          </div>
        )}

        <OAuthButtons mode="register" redirect={rawRedirect} continuation={listingContinuation} />

        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
              {error}
            </div>
          )}

          {sellerQuestionDiscarded && (
            <p role="status" className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-900">
              We cleared your saved question because we couldn’t confirm the account for this registration.
              After signing in, you can enter your question again on the listing.
            </p>
          )}

          {verifySentTo && (
            <div className="rounded-lg bg-green-50 border border-green-200 px-4 py-3 text-sm text-green-700">
              Account created. We sent a verification link to {verifySentTo}.{' '}
              {isListingRedirect ? 'Open the verification link in another tab, then return here to ' : 'Please verify, then '}
              <Link href={loginHref} onNavigate={switchToLogin} className="underline font-medium">sign in</Link>
              {isListingRedirect ? ' with your password.' : '.'}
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
            disabled={loading || awaitingListingVerification}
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

        {!verifySentTo && <p className="mt-6 text-center text-sm text-gray-500">
          Already have an account?{' '}
          {loading ? <span>Sign in</span> : <Link href={loginHref} onNavigate={switchToLogin} className="text-[#3F51B5] hover:underline">
            Sign in
          </Link>}
        </p>}
      </div>
    </div>
  );
}
