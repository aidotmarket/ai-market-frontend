import Link from 'next/link';

export default function PrePurchaseLicensor() {
  return <div className="min-w-0 space-y-1 text-sm text-gray-700 whitespace-normal wrap-break-word">
    <p>Licensor: verified seller via ai.market</p>
    <p>Checkout and licence signing are arranged through ai.market, with payment processed by a third-party payment provider (including Stripe).</p>
    <p>The licensor&apos;s legal identity is recorded in the signed licence held by ai.market.</p>
    <p>After purchase, the buyer&apos;s licence record identifies the seller by order reference and keeps the seller&apos;s legal identity private.</p>
    <p>
      <Link href="/legal/terms" className="font-medium text-indigo-700 underline hover:text-indigo-800">
        Read the ai.market Terms of Service
      </Link>
    </p>
  </div>;
}
