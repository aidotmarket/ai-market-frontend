'use client';

import { customerRefusal, TWO_FACTOR_REFUSALS, customerActionError } from '@/lib/customerMessages';
import { useSectionRecoveryRead } from '@/hooks/useSectionRecoveryRead';
import { sessionMutationError } from '@/api/session-mutation';
import { setupRestriction, setupRefusal } from '@/lib/two-factor-policy';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { PENDING_ACTION_CONTINUATION } from '@/lib/redirect';
import { useAuthStore } from '@/store/auth';
import { disable2FA, regenerateBackupCodes, setup2FA, SSO_MANAGED_2FA_MESSAGE, updateProfile, verify2FASetup } from '@/api/auth';
import { getCapabilities, type CapabilityStatus } from '@/api/capabilities';
import { notifyCapabilitiesChanged } from '@/components/onboarding/SellerSetupProgressBar';
import { useToast } from '@/components/Toast';
import { AxiosError } from 'axios';
import ConnectedApps from './ConnectedApps';
import CareEmailSettings from './CareEmailSettings';
import SellerAuthority from './SellerAuthority';
import SellerPublicName from './SellerPublicName';
import SellerOperationContinuation from './SellerOperationContinuation';
import { companySignInEnabled } from '@/lib/company-sign-in';
import CompanyAuthenticator, { companyEnrollmentOffered } from '@/components/CompanyAuthenticator';
import TotpQrCode from '@/components/TotpQrCode';

import { authSessionOwner, isAuthSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';

type TwoFactorFlow = 'idle' | 'showing_qr' | 'verifying' | 'showing_backup_codes';

// A token refresh keeps the visit; even a transient identity loss retires it.
const settingsIdentity = (state: ReturnType<typeof useAuthStore.getState>) =>
  state.isAuthenticated && state.token ? state.user?.id ?? null : null;

export default function SettingsPage() {
  const accountId = useAuthStore(settingsIdentity);
  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const [visit, setVisit] = useState(0);
  const retireVisit = useCallback(() => setVisit((value) => value + 1), []);
  return <SettingsVisit key={JSON.stringify([accountId, visit, owner])}
    accountId={accountId} retireVisit={retireVisit} />;
}

function SettingsVisit({ accountId, retireVisit }: {
  accountId: string | null;
  retireVisit: () => void;
}) {
  const router = useRouter();
  const { user, refreshAuth } = useAuthStore();
  const { toast } = useToast();

  const lifetime = useRef<{ active: boolean; session: number } | null>(null);
  useLayoutEffect(() => {
    // Effect replay must create a fresh owner, never reactivate retired work.
    const owner = { active: true, session: authSessionOwner() };
    lifetime.current = owner;
    const unsubscribe = useAuthStore.subscribe((state) => {
      if (owner.active && settingsIdentity(state) !== accountId) {
        owner.active = false;
        // Observe every store transition, including coalesced A -> B -> A.
        retireVisit();
      }
    });
    return () => {
      owner.active = false;
      unsubscribe();
    };
  }, [accountId, retireVisit]);

  const ownOperation = useCallback(() => {
    const owner = lifetime.current;
    return () => !!owner?.active && lifetime.current === owner && isAuthSessionOwner(owner.session) && accountId !== null
      && settingsIdentity(useAuthStore.getState()) === accountId;
  }, [accountId]);

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const savedConversationLocale = user?.conversation_locale ?? '';
  const [conversationLocaleDraft, setConversationLocaleDraft] = useState<string | null>(null);
  const conversationLocale = conversationLocaleDraft ?? savedConversationLocale;
  const [savingConversationLocale, setSavingConversationLocale] = useState(false);
  const [twoFactorFlow, setTwoFactorFlow] = useState<TwoFactorFlow>('idle');
  const [securityLoading, setSecurityLoading] = useState(false);
  const [verifyingSetup, setVerifyingSetup] = useState(false);
  const [securityError, setSecurityError] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [totpQrUri, setTotpQrUri] = useState('');
  const [setupExpiresIn, setSetupExpiresIn] = useState<number | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [backupCodesLabel, setBackupCodesLabel] = useState('Save these backup codes before you continue.');
  const [copiedBackupCodes, setCopiedBackupCodes] = useState(false);
  const [enrolledForContinuation, setEnrolledForContinuation] = useState(false);
  const [sellerStatus, setSellerStatus] = useState<CapabilityStatus | null>(null);
  const [capabilitiesError, setCapabilitiesError] = useState(false);
  const settingsHeadingRef = useRef<HTMLHeadingElement>(null);

  const savedFirstName = user?.first_name ?? '';
  const savedLastName = user?.last_name ?? '';
  const savedCompanyName = user?.company_name ?? '';
  useEffect(() => {
    if (ownOperation()()) {
      setFirstName(savedFirstName);
      setLastName(savedLastName);
      setCompanyName(savedCompanyName);
    }
  }, [savedFirstName, savedLastName, savedCompanyName, ownOperation]);

  useEffect(() => {
    if (!ownOperation()() || !user) return;
    const changed =
      firstName !== (user.first_name || '') ||
      lastName !== (user.last_name || '') ||
      companyName !== (user.company_name || '');
    setDirty(changed);
  }, [firstName, lastName, companyName, user, ownOperation]);

  useEffect(() => {
    if (!copiedBackupCodes) return;
    const isCurrent = ownOperation();
    const timer = window.setTimeout(() => { if (isCurrent()) setCopiedBackupCodes(false); }, 2000);
    return () => window.clearTimeout(timer);
  }, [copiedBackupCodes, ownOperation]);

  const retryCapabilities = useSectionRecoveryRead(useCallback(async (current: () => boolean) => {
    const isCurrent = ownOperation();
    if (!isCurrent() || !useAuthStore.getState().user) return;
    setCapabilitiesError(false);
    try {
      const capabilities = await getCapabilities();
      if (current() && isCurrent()) setSellerStatus(capabilities.seller.effective_status);
    } catch (error) {
      if (current() && isCurrent()) {
        setSellerStatus(null);
        setCapabilitiesError(true);
        throw error;
      }
    }
  }, [ownOperation]));

  const handleSave = async () => {
    const isCurrent = ownOperation();
    if (!isCurrent() || savingConversationLocale) return;
    setSaving(true);
    try {
      const { first_name, last_name, company_name } = await updateProfile({
        first_name: firstName.trim() || undefined,
        last_name: lastName.trim() || undefined,
        company_name: companyName.trim() || undefined,
      });
      if (!isCurrent()) return;
      const currentUser = useAuthStore.getState().user;
      if (!currentUser) return;
      useAuthStore.setState({ user: { ...currentUser, first_name, last_name, company_name } });
      setFirstName(first_name ?? '');
      setLastName(last_name ?? '');
      setCompanyName(company_name ?? '');
      notifyCapabilitiesChanged();
      if (!isCurrent()) return;
      toast('Profile updated', 'success');
      if (!isCurrent()) return;
      setDirty(false);
    } catch {
      if (!isCurrent()) return;
      toast(customerActionError('update your profile'), 'error');
    } finally {
      if (isCurrent()) setSaving(false);
    }
  };

  const handleSaveConversationLocale = async () => {
    const isCurrent = ownOperation();
    if (!isCurrent() || saving || savingConversationLocale || conversationLocale === savedConversationLocale) return;
    setSavingConversationLocale(true);
    try {
      const requestedLocale = conversationLocale || null;
      const { conversation_locale } = await updateProfile({ conversation_locale: requestedLocale });
      if (!isCurrent()) return;
      if (conversation_locale !== requestedLocale) {
        toast(customerActionError('save your language preference'), 'error');
        return;
      }
      const currentUser = useAuthStore.getState().user;
      if (!currentUser) return;
      useAuthStore.setState({ user: { ...currentUser, conversation_locale } });
      setConversationLocaleDraft(null);
      toast('Language preference saved', 'success');
    } catch (error) {
      if (!isCurrent()) return;
      const message = error instanceof AxiosError && error.response?.status === 422
        && error.response.data?.detail === 'invalid_conversation_locale'
        ? "That language isn't available."
        : customerActionError('save your language preference');
      toast(message, 'error');
    } finally {
      if (isCurrent()) setSavingConversationLocale(false);
    }
  };

  const resetTwoFactorState = () => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;
    setTwoFactorFlow('idle');
    setSecurityError('');
    setVerifyingSetup(false);
    setTotpSecret('');
    setTotpQrUri('');
    setSetupExpiresIn(null);
    setTotpCode('');
    setBackupCodes([]);
    setBackupCodesLabel('Save these backup codes before you continue.');
    setCopiedBackupCodes(false);
    setEnrolledForContinuation(false);
  };

  const handleSetup2FA = async () => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;
    if (setupRestriction(user)) { setSecurityError(setupRestriction(user)!); return; }
    setSecurityLoading(true);
    setVerifyingSetup(false);
    setSecurityError('');

    try {
      const res = await setup2FA();
      if (!isCurrent()) return;
      setTotpSecret(res.secret);
      setTotpQrUri(res.qr_uri);
      setSetupExpiresIn(res.expires_in);
      setTotpCode('');
      setBackupCodes([]);
      setBackupCodesLabel('Save these backup codes before you continue.');
      setTwoFactorFlow('showing_qr');
    } catch (err) {
      if (!isCurrent()) return;
      if (setupRefusal(err, user)) {
        setSecurityError(setupRefusal(err, user)!);
        setTwoFactorFlow('idle');
      } else if (err instanceof AxiosError) {
        setSecurityError(customerActionError("set up two-factor authentication"));
      } else {
        setSecurityError(customerActionError("set up two-factor authentication"));
      }
    } finally {
      if (isCurrent()) setSecurityLoading(false);
    }
  };

  const handleVerify2FASetup = async () => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;
    if (setupRestriction(user)) { setSecurityError(setupRestriction(user)!); setTwoFactorFlow('idle'); return; }
    setSecurityLoading(true);
    setSecurityError('');
    setVerifyingSetup(true);
    setTwoFactorFlow('verifying');

    try {
      const res = await verify2FASetup(totpCode.trim());
      if (!isCurrent()) return;
      setEnrolledForContinuation(true);
      setBackupCodes(res.backup_codes);
      setBackupCodesLabel('Save these backup codes now. You will need them if you lose access to your authenticator app.');
      setTwoFactorFlow('showing_backup_codes');
      notifyCapabilitiesChanged();
      if (!isCurrent()) return;
      toast('Two-factor authentication enabled', 'success');
    } catch (err) {
      if (!isCurrent()) return;
      setTwoFactorFlow('showing_qr');
      if (setupRefusal(err, user)) {
        setSecurityError(setupRefusal(err, user)!);
        setTwoFactorFlow('idle');
      } else if (err instanceof AxiosError) {
        setSecurityError(customerRefusal(err, TWO_FACTOR_REFUSALS, customerActionError("verify the code")));
      } else {
        setSecurityError(customerRefusal(err, TWO_FACTOR_REFUSALS, customerActionError("verify the code")));
      }
    } finally {
      if (isCurrent()) {
        setVerifyingSetup(false);
        setSecurityLoading(false);
      }
    }
  };

  const handleCopyBackupCodes = async () => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;
    try {
      await navigator.clipboard.writeText(backupCodes.join('\n'));
      if (!isCurrent()) return;
      setCopiedBackupCodes(true);
      toast('Backup codes copied', 'success');
    } catch {
      if (!isCurrent()) return;
      toast(customerActionError("copy backup codes"), 'error');
    }
  };

  const handleTwoFactorDone = async () => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;
    const redirect = new URLSearchParams(window.location.search).get('redirect') || '';
    const returnToReview = enrolledForContinuation && PENDING_ACTION_CONTINUATION.test(redirect);
    setSecurityLoading(true);
    resetTwoFactorState();
    try {
      await refreshAuth();
      if (!isCurrent()) return;
      if (returnToReview) router.push(redirect);
    } catch {
      if (!isCurrent()) return;
      toast(customerActionError("refresh your account"), 'error');
    } finally {
      if (isCurrent()) setSecurityLoading(false);
    }
  };

  const handleSecurityAction = async (action: 'disable' | 'regenerate') => {
    const isCurrent = ownOperation();
    if (!isCurrent()) return;
    setSecurityLoading(true);
    setSecurityError('');

    try {
      if (action === 'disable') {
        const res = await disable2FA();
        if (!isCurrent()) return;
        await useAuthStore.getState().rotateSession(res);
        if (!isCurrent()) return;
        notifyCapabilitiesChanged();
        if (!isCurrent()) return;
        resetTwoFactorState();
        toast(res.message || 'Two-factor authentication disabled', 'success');
        return;
      }

      const res = await regenerateBackupCodes();
      if (!isCurrent()) return;
      setBackupCodes(res.backup_codes);
      setBackupCodesLabel('Your backup codes were regenerated. Store this new set securely; older codes are no longer valid.');
      setTwoFactorFlow('showing_backup_codes');
      setTotpCode('');
      toast('Backup codes regenerated', 'success');
    } catch (err) {
      if (!isCurrent()) return;
      if (sessionMutationError(err)) {
        setSecurityError(sessionMutationError(err)!);
      } else if (err instanceof AxiosError) {
        setSecurityError(
          customerRefusal(err, TWO_FACTOR_REFUSALS, action === 'disable' ? customerActionError("turn off two-factor authentication") : customerActionError("regenerate backup codes"))
        );
      } else {
        setSecurityError(customerRefusal(err, TWO_FACTOR_REFUSALS, action === 'disable' ? customerActionError("turn off two-factor authentication") : customerActionError("regenerate backup codes")));
      }
    } finally {
      if (isCurrent()) setSecurityLoading(false);
    }
  };

  if (!accountId || !user || user.id !== accountId) return null;

  // Never assert Buyer until the capability snapshot has confirmed it.
  const accountType = sellerStatus === 'active' ? 'Seller'
    : sellerStatus === 'provisioning' ? 'Seller (setting up)'
    : user.role === 'admin' && sellerStatus !== null ? 'Admin'
    : sellerStatus !== null ? 'Buyer'
    : capabilitiesError ? null : 'Checking…';
  const isSeller =
    sellerStatus === 'active' ||
    sellerStatus === 'provisioning' ||
    user.role === 'seller' ||
    user.role === 'admin';
  const companySetup = companyEnrollmentOffered(user) || (companySignInEnabled() && user.sso_enforced && !user.totp_enabled && !user.two_factor_provider && user.two_factor_setup_eligible === true);
  const managedSetupMessage = user?.totp_enabled ? null : setupRestriction(user) ?? (securityError === SSO_MANAGED_2FA_MESSAGE || securityError.startsWith('Sign-in security is managed by your ') ? securityError : null);
  const ssoManaged2FA = !!managedSetupMessage;

  return (
    <div className="max-w-2xl">
      <h1
        ref={settingsHeadingRef}
        tabIndex={-1}
        className="text-2xl font-bold text-gray-900 mb-8"
      >
        Settings
      </h1>

      <p className="mb-6"><Link className="text-[#3F51B5] underline" href="/dashboard/settings/wallet">Marketplace wallet</Link></p>

      {/* Profile Section */}
      <section id="profile" className="scroll-mt-6 bg-white rounded-xl border border-gray-200 shadow-sm p-6 mb-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Profile</h2>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="firstName" className="block text-sm font-medium text-gray-700 mb-1">
                First name
              </label>
              <input
                id="firstName"
                type="text"
                value={firstName}
                onChange={(e) => { if (ownOperation()()) setFirstName(e.target.value); }}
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
                onChange={(e) => { if (ownOperation()()) setLastName(e.target.value); }}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
              />
            </div>
          </div>

          {isSeller && (
            <div id="company" className="scroll-mt-6">
              <label htmlFor="companyName" className="block text-sm font-medium text-gray-700 mb-1">
                Company name
              </label>
              <input
                id="companyName"
                type="text"
                value={companyName}
                onChange={(e) => { if (ownOperation()()) setCompanyName(e.target.value); }}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
              />
            </div>
          )}

          <div className="pt-2">
            <button
              onClick={handleSave}
              disabled={!dirty || saving || savingConversationLocale}
              className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {saving ? 'Saving...' : 'Save changes'}
            </button>
          </div>
        </div>
        {isSeller && <SellerPublicName ownOperation={ownOperation} />}
      </section>

      {/* Account Info Section */}
      <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-4">Account</h2>
        <dl className="space-y-3">
          <div className="flex justify-between">
            <dt className="text-sm text-gray-500">Email</dt>
            <dd className="text-sm font-medium text-gray-900">{user.email}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-sm text-gray-500">Role</dt>
            <dd className="text-sm font-medium text-gray-900">{accountType ?? (
              <span>
                Couldn&apos;t load account type.{' '}
                <button type="button" className="text-blue-600 underline" onClick={retryCapabilities}>Try again</button>
              </span>
            )}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-sm text-gray-500">Member since</dt>
            <dd className="text-sm font-medium text-gray-900">
              {new Date(user.created_at).toLocaleDateString('en-US', {
                year: 'numeric', month: 'long', day: 'numeric',
              })}
            </dd>
          </div>
        </dl>
        <div className="mt-4 border-t border-gray-200 pt-4">
          <label htmlFor="conversationLocale" className="block text-sm font-medium text-gray-700 mb-1">
            Language for messages
          </label>
          <select
            id="conversationLocale"
            aria-describedby="conversationLocaleHelp"
            value={conversationLocale}
            onChange={(e) => {
              if (ownOperation()()) {
                const nextLocale = e.target.value;
                setConversationLocaleDraft(nextLocale === savedConversationLocale ? null : nextLocale);
              }
            }}
            disabled={savingConversationLocale}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
          >
            <option value="">Not set</option>
            <option value="en" lang="en">English</option>
            <option value="es" lang="es">Español</option>
            <option value="fr" lang="fr">Français</option>
            <option value="de" lang="de">Deutsch</option>
            <option value="zh-Hans" lang="zh-Hans">中文（简体）</option>
          </select>
          <p id="conversationLocaleHelp" className="mt-1 text-sm text-gray-500">
            Messages from other people on ai.market will be shown to you in this language. Leave it as Not set to see them as written.
          </p>
          <button
            type="button"
            onClick={handleSaveConversationLocale}
            disabled={saving || savingConversationLocale || conversationLocale === savedConversationLocale}
            className="mt-3 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {savingConversationLocale ? 'Saving...' : 'Save language preference'}
          </button>
        </div>
      </section>

      <CareEmailSettings accountId={accountId} ownOperation={ownOperation} />

      <section id="security" className="scroll-mt-6 bg-white rounded-xl border border-gray-200 shadow-sm p-6 mt-6">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Security</h2>
            <p className="mt-1 text-sm text-gray-500">
              Manage two-factor authentication for your account.
            </p>
          </div>
          {user.totp_enabled ? (
            <span className="inline-flex items-center rounded-full bg-green-100 px-3 py-1 text-xs font-medium text-green-700">
              2FA Enabled
            </span>
          ) : (
            <span className="inline-flex items-center rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-700">
              {user.two_factor_setup_reason === 'two_factor_managed_by_provider' ? 'Provider sign-in' : '2FA Disabled'}
            </span>
          )}
        </div>

        <div className="space-y-4">
          {companySetup && <CompanyAuthenticator key={companySignInEnabled() ? user.id : `${user.id}:${useAuthStore.getState().token}`} />}
          {user.sso_enforced && user.totp_enabled && <CompanyAuthenticator recovery key={companySignInEnabled() ? `recovery:${user.id}` : `recovery:${user.id}:${useAuthStore.getState().token}`} />}
          <div className="flex items-center justify-between gap-4 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-gray-900">Two-factor authentication</p>
              <p className="text-sm text-gray-500">
                {ssoManaged2FA ? managedSetupMessage : user.totp_enabled ? 'Your account requires an authenticator code at sign-in.' : 'Add an authenticator app for stronger account protection.'}
              </p>
            </div>
            {!user.totp_enabled && !ssoManaged2FA && !companySetup && (
              <button
                onClick={() => void handleSetup2FA()}
                disabled={securityLoading}
                className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {securityLoading && twoFactorFlow === 'idle' ? 'Starting...' : 'Enable two-factor authentication'}
              </button>
            )}
          </div>

          {securityError && !ssoManaged2FA && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              {securityError}
            </div>
          )}

          {!ssoManaged2FA && twoFactorFlow === 'showing_qr' && (
            <div className="rounded-lg border border-gray-200 p-4">
              <h3 className="text-sm font-semibold text-gray-900 mb-3">Set up your authenticator app</h3>
              <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                <TotpQrCode
                  uri={totpQrUri}
                  className="h-40 w-40 rounded-lg border border-gray-200 bg-white p-2"
                />
                <div className="flex-1 space-y-3">
                  <p className="text-sm text-gray-600">
                    Scan the QR code in your authenticator app, or enter the secret manually.
                  </p>
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-gray-500 mb-1">Manual entry secret</p>
                    <code className="block rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-900 break-all">{totpSecret}</code>
                  </div>
                  {setupExpiresIn !== null && (
                    <p className="text-xs text-gray-500">Setup expires in {setupExpiresIn} seconds.</p>
                  )}
                </div>
              </div>

              <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label htmlFor="totpCode" className="block text-sm font-medium text-gray-700 mb-1">
                    6-digit code
                  </label>
                  <input
                    id="totpCode"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => { if (ownOperation()()) setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6)); }}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
                    placeholder="123456"
                  />
                </div>
                <div className="flex gap-3">
                  <button
                    onClick={() => handleVerify2FASetup()}
                    disabled={securityLoading || totpCode.trim().length !== 6}
                    className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {securityLoading && verifyingSetup ? 'Verifying...' : 'Verify and enable'}
                  </button>
                  <button
                    onClick={resetTwoFactorState}
                    disabled={securityLoading}
                    className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {twoFactorFlow === 'showing_backup_codes' && backupCodes.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-amber-900">Backup codes</h3>
                  <p className="mt-1 text-sm text-amber-800">{backupCodesLabel}</p>
                </div>
                <button
                  onClick={handleCopyBackupCodes}
                  className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100 transition-colors"
                >
                  {copiedBackupCodes ? 'Copied!' : 'Copy all'}
                </button>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {backupCodes.map((code) => (
                  <div key={code} className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm font-medium text-gray-900">
                    {code}
                  </div>
                ))}
              </div>

              <div className="mt-4">
                <button
                  onClick={handleTwoFactorDone}
                  disabled={securityLoading}
                  className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {securityLoading ? 'Refreshing...' : 'Done'}
                </button>
              </div>
            </div>
          )}

          {user.totp_enabled && (
            <div className="flex flex-wrap gap-3">
              <button
                onClick={() => void handleSecurityAction('disable')}
                disabled={securityLoading}
                className="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                Disable 2FA
              </button>
              <button
                onClick={() => void handleSecurityAction('regenerate')}
                disabled={securityLoading}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                Regenerate backup codes
              </button>
            </div>
          )}
        </div>
      </section>
      <ConnectedApps />
      <SellerAuthority />
      <SellerOperationContinuation />
    </div>
  );
}
