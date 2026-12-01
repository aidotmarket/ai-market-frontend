import Link from 'next/link';

export default function PrePurchaseLicensor() {
  return <div className="min-w-0 space-y-1 text-sm text-gray-700 whitespace-normal wrap-break-word">
    <p>Licensor: verified seller via ai.market</p>
    <p>Checkout, payment, and licence signing happen on ai.market.</p>
    <p>The licensor&apos;s legal identity is recorded in the signed licence held by ai.market.</p>
    <p>
      <Link href="/legal/terms" className="font-medium text-[#3F51B5] underline hover:text-[#303F9F]">
        Read the ai.market Terms of Service
      </Link>
    </p>
  </div>;
}
