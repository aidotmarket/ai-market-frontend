'use client';

import { customerActionError } from '@/lib/customerMessages';
import { useState, useSyncExternalStore } from 'react';
import * as authApi from '@/api/auth';
import { REQUEST_FORM_PATH } from '@/lib/request-prefill';
import { oauthRequestEmail, prepareRequestIntent, saveRequestAuthReturn } from '@/lib/request-auth-return';

interface OAuthButtonsProps {
  mode: 'login' | 'register';
  redirect?: string | null;
  intent?: string;
  email?: string;
}

type Provider = 'google' | 'github';
let loadingProvider: Provider | null = null;
let providerStart: Promise<void> | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSnapshot = () => loadingProvider;
const getServerSnapshot = () => null;

export function startProviderOAuth(provider: Provider, redirect?: string | null, intent?: string, email?: string): Promise<void> {
  if (providerStart) return providerStart;
  loadingProvider = provider;
  // Install the shared flight before invoking the API or notifying subscribers.
  providerStart = Promise.resolve().then(async () => {
    const expectedEmail = intent && await oauthRequestEmail(intent, email);
    const data = await authApi.oauthAuthorize(provider);
    await prepareRequestIntent(intent, 'oauth', { email: expectedEmail, nonce: data.nonce });
    sessionStorage.setItem('oauth_nonce', data.nonce);
    saveRequestAuthReturn('oauth', intent ? REQUEST_FORM_PATH : redirect);
    window.location.href = data.authorization_url;
  }).catch((error) => {
    providerStart = null;
    loadingProvider = null;
    listeners.forEach((listener) => listener());
    throw error;
  });
  listeners.forEach((listener) => listener());
  // Successful starts stay locked until the browser leaves this document.
  return providerStart;
}

export default function OAuthButtons({ mode, redirect, intent, email }: OAuthButtonsProps) {
  const loadingProvider = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const [error, setError] = useState('');

  const handleOAuth = async (provider: 'google' | 'github') => {
    setError('');
    try {
      await startProviderOAuth(provider, redirect, intent, email);
    } catch {
      setError(customerActionError(`sign in with ${provider === 'google' ? 'Google' : 'GitHub'}`));
    }
  };

  return (
    <div className="space-y-3">
      {error && (
        <div className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <button
        type="button"
        disabled={loadingProvider !== null}
        onClick={() => handleOAuth('google')}
        className="w-full flex items-center justify-center gap-3 rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {loadingProvider === 'google' ? (
          <Spinner />
        ) : (
          <svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg">
            <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 01-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z" fill="#4285F4"/>
            <path d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 009 18z" fill="#34A853"/>
            <path d="M3.964 10.71A5.41 5.41 0 013.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 000 9c0 1.452.348 2.827.957 4.042l3.007-2.332z" fill="#FBBC05"/>
            <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 00.957 4.958L3.964 6.29C4.672 4.163 6.656 2.58 9 3.58z" fill="#EA4335"/>
          </svg>
        )}
        Continue with Google
      </button>

      <button
        type="button"
        disabled={loadingProvider !== null}
        onClick={() => handleOAuth('github')}
        className="w-full flex items-center justify-center gap-3 rounded-lg border border-transparent px-4 py-2.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
        style={{ backgroundColor: '#24292e' }}
      >
        {loadingProvider === 'github' ? (
          <Spinner />
        ) : (
          <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
            <path fillRule="evenodd" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>
          </svg>
        )}
        Continue with GitHub
      </button>

      <div className="relative my-4">
        <div className="absolute inset-0 flex items-center">
          <div className="w-full border-t border-gray-300" />
        </div>
        <div className="relative flex justify-center text-sm">
          <span className="bg-white px-4 text-gray-500">
            or continue with email
          </span>
        </div>
      </div>
    </div>
  );
}

function Spinner() {
  return (
    <svg className="animate-spin h-4 w-4" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
    </svg>
  );
}
