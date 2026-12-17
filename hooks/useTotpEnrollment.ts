'use client';

import { useCallback, useEffect, useState } from 'react';
import { setup2FA, verify2FASetup } from '@/api/auth';
import { customerActionError, customerRefusal, TWO_FACTOR_REFUSALS } from '@/lib/customerMessages';
import { setupRefusal, setupRestriction } from '@/lib/two-factor-policy';
import type { User } from '@/types';

export type TwoFactorFlow = 'idle' | 'showing_qr' | 'verifying' | 'showing_backup_codes';

const INITIAL_LABEL = 'Save these backup codes before you continue.';
const VERIFIED_LABEL = 'Save these backup codes now. You will need them if you lose access to your authenticator app.';

interface Options {
  user: User | null;
  beginOperation: () => () => boolean;
  toast: (message: string, type?: 'success' | 'error' | 'info') => void;
  onVerified?: () => void;
  trackCopied?: boolean;
}

export function useTotpEnrollment({ user, beginOperation, toast, onVerified, trackCopied = false }: Options) {
  const [twoFactorFlow, setTwoFactorFlow] = useState<TwoFactorFlow>('idle');
  const [securityLoading, setSecurityLoading] = useState(false);
  const [verifyingSetup, setVerifyingSetup] = useState(false);
  const [securityError, setSecurityError] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [totpQrUri, setTotpQrUri] = useState('');
  const [setupExpiresIn, setSetupExpiresIn] = useState<number | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [backupCodesLabel, setBackupCodesLabel] = useState(INITIAL_LABEL);
  const [copiedBackupCodes, setCopiedBackupCodes] = useState(false);
  const [enrolledForContinuation, setEnrolledForContinuation] = useState(false);

  useEffect(() => {
    if (!trackCopied || !copiedBackupCodes) return;
    const isCurrent = beginOperation();
    const timer = window.setTimeout(() => { if (isCurrent()) setCopiedBackupCodes(false); }, 2000);
    return () => window.clearTimeout(timer);
  }, [trackCopied, copiedBackupCodes, beginOperation]);

  const resetTwoFactorState = useCallback((clearLoading = false) => {
    if (!beginOperation()()) return;
    setTwoFactorFlow('idle'); setSecurityError(''); setVerifyingSetup(false);
    if (clearLoading) setSecurityLoading(false);
    setTotpSecret(''); setTotpQrUri(''); setSetupExpiresIn(null); setTotpCode('');
    setBackupCodes([]); setBackupCodesLabel(INITIAL_LABEL);
    setCopiedBackupCodes(false); setEnrolledForContinuation(false);
  }, [beginOperation]);

  const handleSetup2FA = async () => {
    const isCurrent = beginOperation();
    if (!isCurrent()) return;
    const restriction = setupRestriction(user);
    if (restriction) { setSecurityError(restriction); return; }
    setSecurityLoading(true); setVerifyingSetup(false); setSecurityError('');
    try {
      const res = await setup2FA();
      if (!isCurrent()) return;
      setTotpSecret(res.secret); setTotpQrUri(res.qr_uri); setSetupExpiresIn(res.expires_in);
      setTotpCode(''); setBackupCodes([]); setBackupCodesLabel(INITIAL_LABEL);
      setTwoFactorFlow('showing_qr');
    } catch (err) {
      if (!isCurrent()) return;
      const refusal = setupRefusal(err, user);
      setSecurityError(refusal ?? customerActionError('set up two-factor authentication'));
      if (refusal) setTwoFactorFlow('idle');
    } finally {
      if (isCurrent()) setSecurityLoading(false);
    }
  };

  const handleVerify2FASetup = async () => {
    const isCurrent = beginOperation();
    if (!isCurrent()) return;
    const restriction = setupRestriction(user);
    if (restriction) { setSecurityError(restriction); setTwoFactorFlow('idle'); return; }
    setSecurityLoading(true); setSecurityError(''); setVerifyingSetup(true); setTwoFactorFlow('verifying');
    try {
      const res = await verify2FASetup(totpCode.trim());
      if (!isCurrent()) return;
      setEnrolledForContinuation(true); setBackupCodes(res.backup_codes);
      setBackupCodesLabel(VERIFIED_LABEL); setTwoFactorFlow('showing_backup_codes');
      onVerified?.();
      if (isCurrent()) toast('Two-factor authentication enabled', 'success');
    } catch (err) {
      if (!isCurrent()) return;
      const refusal = setupRefusal(err, user);
      setTwoFactorFlow(refusal ? 'idle' : 'showing_qr');
      setSecurityError(refusal ?? customerRefusal(err, TWO_FACTOR_REFUSALS, customerActionError('verify the code')));
    } finally {
      if (isCurrent()) { setVerifyingSetup(false); setSecurityLoading(false); }
    }
  };

  const handleCopyBackupCodes = async () => {
    const isCurrent = beginOperation();
    if (!isCurrent()) return;
    try {
      await navigator.clipboard.writeText(backupCodes.join('\n'));
      if (!isCurrent()) return;
      if (trackCopied) setCopiedBackupCodes(true);
      toast('Backup codes copied', 'success');
    } catch {
      if (isCurrent()) toast(customerActionError('copy backup codes'), 'error');
    }
  };

  const handleCodeChange = (rawValue: string) => {
    if (beginOperation()()) setTotpCode(rawValue.replace(/\D/g, '').slice(0, 6));
  };

  const showBackupCodes = (codes: string[], label: string) => {
    setBackupCodes(codes); setBackupCodesLabel(label); setTwoFactorFlow('showing_backup_codes'); setTotpCode('');
  };

  return {
    twoFactorFlow, securityLoading, setSecurityLoading, verifyingSetup, securityError, setSecurityError,
    totpSecret, totpQrUri, setupExpiresIn, totpCode, backupCodes, backupCodesLabel,
    copiedBackupCodes, enrolledForContinuation, resetTwoFactorState, handleSetup2FA,
    handleVerify2FASetup, handleCopyBackupCodes, handleCodeChange, showBackupCodes,
  };
}
