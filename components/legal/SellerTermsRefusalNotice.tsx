'use client';

import Link from 'next/link';
import { SELLER_TERMS_COPY, sellerTermsAcceptHref, type SellerTermsRefusal } from '@/lib/seller-terms-refusal';

/** Announces a seller Terms refusal with the acceptance link or a retry, in the screen's error style. */
export default function SellerTermsRefusalNotice({ refusal, returnPath, onRetry, retryDisabled, message, className }: {
  refusal: SellerTermsRefusal;
  /** The screen to come back to after acceptance. */
  returnPath: string | null;
  onRetry?: () => void;
  retryDisabled?: boolean;
  /** Screen-specific wording when the default would be untrue. */
  message?: string;
  className?: string;
}) {
  const text = message ?? (refusal === 'acceptance_required' ? SELLER_TERMS_COPY.acceptanceRequired : SELLER_TERMS_COPY.checkUnavailable);
  return <div role="alert" className={className ?? 'rounded border border-red-300 p-3 text-sm text-red-700'}>
    <p>{text}</p>
    {refusal === 'acceptance_required'
      ? <Link href={sellerTermsAcceptHref(returnPath)} prefetch={false} className="mt-1 inline-block font-semibold underline underline-offset-2">{SELLER_TERMS_COPY.link}</Link>
      : onRetry && <button type="button" onClick={onRetry} disabled={retryDisabled} className="mt-1 font-semibold underline underline-offset-2 disabled:opacity-50">{SELLER_TERMS_COPY.retry}</button>}
  </div>;
}
