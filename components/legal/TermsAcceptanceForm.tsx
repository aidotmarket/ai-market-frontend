'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AxiosError } from 'axios';
import { acceptTerms, getCurrentTerms, type CurrentTerms, type TermsAcceptanceContext, type TermsAcceptResponse, type TermsDocumentKind, type TermsPartyContext } from '@/api/legal';
import { isTermsVersion, usesCardProceedsTerms } from '@/lib/termsVersion';
import { TERMS_1_2_BOX_1, TERMS_1_2_BOX_3 } from './terms12Copy';
import CountrySelect from '@/components/CountrySelect';
import { useAuthStore } from '@/store/auth';

const ACK_BOX_1 = 'I understand ai.market is non-custodial. It never touches, stores, or moves the data. It is not a party to any transaction, it does not mediate deals, and it does not guarantee that any dataset is accurate, lawful, or fit for purpose. The deal and its risks are between the buyer and the seller.';
const ACK_BOX_2 = 'I understand that if I am introduced to a counterparty through ai.market, I must complete that transaction on ai.market. Taking it off the platform within 24 months is a breach of these Terms, and ai.market may pursue the remedies available to it under these Terms and the law.';
const ACK_BOX_3 = 'I understand that disputes are strictly between the buyer and the seller, that ai.market does not mediate them, and that by using the marketplace I give up and waive all legal recourse and all right to bring any claim or legal action against the ai.market Parties, and I waive any right to a jury trial and to bring or join a class action, to the maximum extent permitted by law.';
const TERMS_LOAD_ERROR = 'Could not load the current terms. Please try again.';
const TERMS_UPDATED = 'The terms were just updated. Please review the new version and accept again.';
const INTERNATIONAL_TERMS_UPDATED = 'The terms were updated. Please review and accept the latest version.';

interface SigningTerms {
  version: string;
  hash: string;
  acknowledgements: [string, string, string];
  documentUrl?: string;
}

function signingTerms(current: CurrentTerms, documentKind?: TermsDocumentKind): SigningTerms | null {
  const { terms_version: version, terms_hash_sha256: hash } = current;
  if (typeof version !== 'string' || !version || typeof hash !== 'string' || !hash) return null;
  if (documentKind === 'held_seller') {
    const { ack_box1, ack_box2, ack_box3 } = current.checkbox_snapshot ?? {};
    if (!current.text_url || !ack_box1?.trim() || !ack_box2?.trim() || !ack_box3?.trim()) return null;
    return { version, hash, acknowledgements: [ack_box1, ack_box2, ack_box3], documentUrl: current.text_url };
  }
  if (!isTermsVersion(version)) return null;

  const snapshot = current.checkbox_snapshot?.ack_box2;
  // The actual checkbox replaces the glyph in the canonical Markdown line.
  const box2 = version === '1.3' && typeof snapshot === 'string' ? snapshot.replace(/^☐\s*/, '').trim() : ACK_BOX_2;
  if (version === '1.3' && (typeof snapshot !== 'string' || !box2)) return null;
  const cardProceeds = usesCardProceedsTerms(version);
  return { version, hash, acknowledgements: [cardProceeds ? TERMS_1_2_BOX_1 : ACK_BOX_1, box2, cardProceeds ? TERMS_1_2_BOX_3 : ACK_BOX_3] };
}

export interface TermsAcceptancePrefill {
  signerFullName?: string;
  signerTitle?: string;
  businessLegalName?: string;
  jurisdiction?: string;
}

interface TermsAcceptanceFormProps {
  context: TermsPartyContext;
  acceptanceContext?: TermsAcceptanceContext;
  compact?: boolean;
  onAccepted?: (acceptance: TermsAcceptResponse) => void;
  prefill?: TermsAcceptancePrefill;
  documentKind?: TermsDocumentKind;
  isCurrent?: () => boolean;
}

export default function TermsAcceptanceForm({ context, acceptanceContext = 'buyer', compact = false, onAccepted, prefill, documentKind, isCurrent }: TermsAcceptanceFormProps) {
  const heldSeller = documentKind === 'held_seller';
  const user = useAuthStore((s) => s.user);
  const [signerFullName, setSignerFullName] = useState(prefill?.signerFullName ?? fullName(user?.first_name, user?.last_name));
  const [signerTitle, setSignerTitle] = useState(prefill?.signerTitle ?? '');
  const [businessLegalName, setBusinessLegalName] = useState(prefill?.businessLegalName ?? user?.company_name ?? '');
  const [jurisdiction, setJurisdiction] = useState(prefill?.jurisdiction ?? '');
  const [terms, setTerms] = useState<SigningTerms | null>(null);
  const [authorityAck, setAuthorityAck] = useState(false);
  const [ackBox1, setAckBox1] = useState(false);
  const [ackBox2, setAckBox2] = useState(false);
  const [ackBox3, setAckBox3] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const submissionInFlight = useRef(false);
  const readSigningTerms = useCallback(async () => signingTerms(await getCurrentTerms(documentKind), documentKind), [documentKind]);

  useEffect(() => {
    let cancelled = false;
    readSigningTerms().then((current) => {
      if (!current) throw new Error(TERMS_LOAD_ERROR);
      if (!cancelled) setTerms(current);
    }).catch(() => {
      if (!cancelled) setError(TERMS_LOAD_ERROR);
    });
    return () => { cancelled = true; };
  }, [readSigningTerms]);

  const requiresJurisdiction = terms !== null && (heldSeller || terms.version !== '1.0');
  const requiresAuthority = context.scope === 'organization' || requiresJurisdiction;
  const canSubmit = terms !== null &&
    (!requiresJurisdiction || /^[A-Za-z]{2}$/.test(jurisdiction.trim())) &&
    ackBox1 &&
    ackBox2 &&
    ackBox3 &&
    signerFullName.trim().length > 0 &&
    signerTitle.trim().length > 0 &&
    businessLegalName.trim().length > 0 &&
    (!requiresAuthority || authorityAck);

  const resetAcknowledgements = () => {
    setAckBox1(false);
    setAckBox2(false);
    setAckBox3(false);
    setAuthorityAck(false);
  };

  const refreshTerms = async (reviewMessage = '') => {
    setRefreshing(true);
    setTerms(null);
    resetAcknowledgements();
    setError(reviewMessage);
    try {
      const current = await readSigningTerms();
      if (!current) throw new Error(TERMS_LOAD_ERROR);
      setTerms(current);
    } catch {
      setError([reviewMessage, TERMS_LOAD_ERROR].filter(Boolean).join(' '));
    } finally {
      setRefreshing(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!terms || !canSubmit || submitted || submissionInFlight.current || isCurrent?.() === false) return;

    submissionInFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      // Recheck the version and acknowledgements before recording the signature.
      const current = await readSigningTerms();
      if (isCurrent?.() === false) return;
      if (!current) {
        setTerms(null);
        resetAcknowledgements();
        setError(TERMS_LOAD_ERROR);
        return;
      }
      if (current.version !== terms.version || current.hash !== terms.hash ||
          current.acknowledgements.some((label, index) => label !== terms.acknowledgements[index])) {
        setTerms(current);
        resetAcknowledgements();
        setError(TERMS_UPDATED);
        return;
      }
      const acceptance = await acceptTerms({
        ...context,
        context: acceptanceContext,
        ...(documentKind ? { document_kind: documentKind } : {}),
        terms_version: terms.version,
        terms_hash_sha256: terms.hash,
        signer_full_name: signerFullName.trim(),
        signer_title: signerTitle.trim(),
        business_legal_name: businessLegalName.trim(),
        ...(requiresJurisdiction ? { jurisdiction: jurisdiction.trim().toUpperCase() } : {}),
        authority_ack: requiresAuthority && authorityAck,
        ack_box1: ackBox1,
        ack_box2: ackBox2,
        ack_box3: ackBox3,
      });
      if (isCurrent?.() === false) return;
      setSubmitted(true);
      onAccepted?.(acceptance);
    } catch (err) {
      const response = err instanceof AxiosError ? err.response : undefined;
      const detail = response?.data?.detail;
      const code = typeof detail === 'object' && detail !== null ? detail.code : undefined;
      if (response?.status === 409 && code === 'TERMS_VERSION_CHANGED') {
        await refreshTerms(heldSeller ? INTERNATIONAL_TERMS_UPDATED : TERMS_UPDATED);
      } else if (code === 'SELLER_ACCESS_REQUIRED' || response?.data?.code === 'SELLER_ACCESS_REQUIRED') setError('Only sellers can accept these terms as a seller.');
      else if (code === 'SELLER_LEGAL_IDENTITY_REQUIRED') setError('seller_identity_required');
      else if (code === 'LEGAL_IDENTITY_REQUIRED') setError('identity_required');
      else if (code === 'LEGAL_IDENTITY_CONFLICT') setError('identity_conflict');
      else if (code === 'LEGAL_IDENTITY_INVALID') setError('identity_invalid');
      else setError('Could not record acceptance. Please try again.');
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="rounded-lg border border-green-200 bg-green-50 px-4 py-4 text-sm text-green-800">
        Terms accepted. You can continue using ai.market.
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className={compact ? 'space-y-5' : 'space-y-6'}>
      {(!heldSeller || terms?.documentUrl) && <div className="rounded-lg border border-[#C5CAE9] bg-[#E8EAF6] px-4 py-3 text-sm text-[#303F9F]">
        Review the full terms before signing.{' '}
        <Link href={terms?.documentUrl ?? '/legal/terms'} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-2">
          {heldSeller ? 'Open the international payout addendum' : 'Open Terms and Conditions'}
        </Link>
      </div>}

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error === 'seller_identity_required' ? <>Add your legal name in Seller Workspace before accepting as a seller. <Link href="/dashboard/seller-workspace" className="underline">Open Seller Workspace</Link></>
            : error === 'identity_required' ? <>We could not confirm your legal identity for this acceptance. Contact support from the email address on your ai.market account and include reference code: <strong>LEGAL_IDENTITY_REQUIRED</strong>. <Link href="/support" className="underline">Contact support</Link></>
            : error === 'identity_conflict' ? <>Your legal name doesn&apos;t match our records. Contact support. <Link href="/seller-workspace/support/legal-identity" className="underline">Contact support</Link></>
            : error === 'identity_invalid' ? 'Check the name and country and try again.' : error}
          {!terms && (
            <button type="button" onClick={() => refreshTerms()} disabled={refreshing || submitting} className="ml-2 font-semibold underline underline-offset-2 disabled:opacity-50">
              {refreshing ? 'Loading terms...' : 'Try again'}
            </button>
          )}
        </div>
      )}

      {terms && <fieldset className="space-y-3">
        <legend className="text-sm font-semibold text-gray-900">Required acknowledgements</legend>
        <RequiredCheckbox id="ack-box-1" checked={ackBox1} onChange={setAckBox1} label={terms.acknowledgements[0]} />
        <RequiredCheckbox id="ack-box-2" checked={ackBox2} onChange={setAckBox2} label={terms.acknowledgements[1]} />
        <RequiredCheckbox id="ack-box-3" checked={ackBox3} onChange={setAckBox3} label={terms.acknowledgements[2]} />
      </fieldset>}

      <div className="grid gap-4 sm:grid-cols-3">
        <TextField id="signer-full-name" label="Full legal name" value={signerFullName} onChange={setSignerFullName} />
        <TextField id="signer-title" label="Title" value={signerTitle} onChange={setSignerTitle} />
        <TextField id="business-legal-name" label="Business legal name" value={businessLegalName} onChange={heldSeller ? undefined : setBusinessLegalName} />
        {requiresJurisdiction && (heldSeller ? (
          <TextField id="terms-jurisdiction" label="Country" value={jurisdiction} />
        ) : <div>
          <label htmlFor="terms-jurisdiction" className="mb-1 block text-sm font-medium text-gray-700">Country <span className="text-red-500">*</span></label>
          <CountrySelect id="terms-jurisdiction" required value={jurisdiction} onChange={setJurisdiction} className="w-full rounded-lg border border-gray-300 px-3 py-2" />
        </div>)}
      </div>

      {requiresAuthority && (
        <RequiredCheckbox
          id="authority-ack"
          checked={authorityAck}
          onChange={setAuthorityAck}
          label={heldSeller && context.scope === 'individual' ? 'I am authorized to accept this addendum' : 'I am authorized to bind this business'}
        />
      )}
      {requiresAuthority && context.scope === 'organization' && !heldSeller && (
        <p className="text-sm text-gray-600">If you can&apos;t sign for your company, ask your account administrator to open this page.</p>
      )}

      <button
        type="submit"
        disabled={!canSubmit || submitting}
        className="inline-flex w-full items-center justify-center rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
      >
        {submitting ? 'Recording acceptance...' : heldSeller ? 'Accept addendum and submit request' : 'Accept and sign'}
      </button>
    </form>
  );
}

function RequiredCheckbox({
  id,
  checked,
  onChange,
  label,
}: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <label htmlFor={id} className="flex items-start gap-3 rounded-lg border border-gray-200 bg-white px-4 py-3 text-sm leading-6 text-gray-700">
      <input
        id={id}
        type="checkbox"
        required
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-1 h-4 w-4 rounded border-gray-300 text-[#3F51B5] focus:ring-[#3F51B5]"
      />
      <span>{label}</span>
    </label>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange?: (value: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-medium text-gray-700">
        {label} <span className="text-red-500">*</span>
      </label>
      <input
        id={id}
        type="text"
        required
        value={value}
        readOnly={!onChange}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-transparent focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
      />
    </div>
  );
}

function fullName(firstName?: string | null, lastName?: string | null) {
  return [firstName, lastName].filter(Boolean).join(' ');
}
