'use client';

import TotpQrCode from '@/components/TotpQrCode';

interface Props {
  showQr: boolean;
  showBackupCodes: boolean;
  totpQrUri: string;
  totpSecret: string;
  setupExpiresIn: number | null;
  totpCode: string;
  onCodeChange: (value: string) => void;
  onVerify: () => void;
  onCancel: () => void;
  backupCodes: string[];
  backupCodesLabel: string;
  onCopyBackupCodes: () => void;
  copiedBackupCodes?: boolean;
  onDone: () => void;
  securityLoading: boolean;
  verifyingLabel: string;
  doneLabel: string;
  codeInputId: string;
  variant: 'dashboard' | 'settings';
}

export default function TotpEnrollmentPanel({
  showQr, showBackupCodes, totpQrUri, totpSecret, setupExpiresIn, totpCode,
  onCodeChange, onVerify, onCancel, backupCodes, backupCodesLabel,
  onCopyBackupCodes, copiedBackupCodes = false, onDone, securityLoading,
  verifyingLabel, doneLabel, codeInputId, variant,
}: Props) {
  const isDashboard = variant === 'dashboard';
  const copyButton = (
    <button
      onClick={onCopyBackupCodes}
      className={`${isDashboard ? 'mt-4 ' : ''}rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100 transition-colors`}
    >
      {!isDashboard && copiedBackupCodes ? 'Copied!' : 'Copy all'}
    </button>
  );

  return (
    <>
      {showQr && (
        <div className={isDashboard ? 'mt-4 rounded-lg border border-gray-200 bg-white p-4' : 'rounded-lg border border-gray-200 p-4'}>
          <h3 className="text-sm font-semibold text-gray-900 mb-3">Set up your authenticator app</h3>
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <TotpQrCode uri={totpQrUri} className={`${isDashboard ? 'h-36 w-36' : 'h-40 w-40'} rounded-lg border border-gray-200 bg-white p-2`} />
            <div className="flex-1 space-y-3">
              <p className="text-sm text-gray-600">Scan the QR code in your authenticator app, or enter the secret manually.</p>
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-gray-500 mb-1">Manual entry secret</p>
                <code className="block rounded-lg bg-gray-50 px-3 py-2 text-sm text-gray-900 break-all">{totpSecret}</code>
              </div>
              {setupExpiresIn !== null && <p className="text-xs text-gray-500">Setup expires in {setupExpiresIn} seconds.</p>}
            </div>
          </div>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1">
              <label htmlFor={codeInputId} className="block text-sm font-medium text-gray-700 mb-1">6-digit code</label>
              <input
                id={codeInputId} type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                value={totpCode} onChange={(e) => onCodeChange(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:border-transparent"
                placeholder="123456"
              />
            </div>
            <div className="flex gap-3">
              <button onClick={onVerify} disabled={securityLoading || totpCode.trim().length !== 6} className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
                {verifyingLabel}
              </button>
              <button onClick={onCancel} disabled={securityLoading} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {showBackupCodes && backupCodes.length > 0 && (
        <div className={`${isDashboard ? 'mt-4 ' : ''}rounded-lg border border-amber-200 bg-amber-50 p-4`}>
          <div className={isDashboard ? undefined : 'flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between'}>
            <div>
              <h3 className="text-sm font-semibold text-amber-900">Backup codes</h3>
              <p className="mt-1 text-sm text-amber-800">{backupCodesLabel}</p>
            </div>
            {!isDashboard && copyButton}
          </div>
          <div className={`mt-4 grid grid-cols-2 gap-2${isDashboard ? '' : ' sm:grid-cols-3'}`}>
            {backupCodes.map((code) => (
              <div key={code} className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm font-medium text-gray-900">{code}</div>
            ))}
          </div>
          {isDashboard && copyButton}
          <button onClick={onDone} disabled={securityLoading} className="mt-4 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
            {doneLabel}
          </button>
        </div>
      )}
    </>
  );
}
